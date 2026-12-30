//! NSH 0.10.1's stock web compositor only probes WebGPU. Use the core's
//! WebGpuViews hook to also support WebGL2 (notably non-secure LAN origins).
//! Canvases belong to NSH; no elements are created here. A GL device must be
//! created against its specific surface, so keep one per *mounted* pane.
use nsh_core::{
    JsonValue, NodeId,
    animation::AnimatedPropValue,
    gpu::{
        GpuSource,
        web::{self, EventSink, WebGpuViews},
    },
};
use nsh_gpu::{GpuContext, GpuFrame, GpuFrameParts, GpuRenderer, make_renderer};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    sync::Arc,
};
use wasm_bindgen::{JsCast, closure::Closure};
use wgpu::*;

#[derive(Default)]
struct Views {
    panes: RefCell<HashMap<NodeId, Rc<RefCell<Pane>>>>,
    sink: RefCell<Option<EventSink>>,
    pending: Cell<bool>,
}
thread_local! {static VIEWS:&'static Views=Box::leak(Box::default());}
pub fn install() {
    VIEWS.with(|views| web::install(*views))
}
struct SurfaceState {
    surface: Surface<'static>,
    device: Device,
    queue: Queue,
    config: SurfaceConfiguration,
}
struct Pane {
    renderer: Box<dyn GpuRenderer>,
    gpu: Option<SurfaceState>,
    size: (u32, u32),
    scale: f32,
    hidden: bool,
    dirty: bool,
    started: nsh_core::time::Instant,
}

async fn open(id: NodeId) -> Result<SurfaceState, String> {
    let instance = wgpu::util::new_instance_with_webgpu_detection(InstanceDescriptor {
        backends: Backends::BROWSER_WEBGPU | Backends::GL,
        ..InstanceDescriptor::new_without_display_handle()
    })
    .await;
    // NSH indexes the player's own canvases by node ID on its WASM memory.
    let canvases = js_sys::Reflect::get(&wasm_bindgen::memory(), &"__nshGpuCanvases".into())
        .map_err(|_| "missing NSH GPU registry")?
        .dyn_into::<js_sys::Map>()
        .map_err(|_| "invalid NSH GPU registry")?;
    let canvas = canvases
        .get(&(id as f64).into())
        .dyn_into::<web_sys::HtmlCanvasElement>()
        .map_err(|_| "canvas removed")?;
    let surface = instance
        .create_surface(SurfaceTarget::Canvas(canvas))
        .map_err(super::error)?;
    let adapter = instance
        .request_adapter(&RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        })
        .await
        .map_err(super::error)?;
    let (device, queue) = adapter
        .request_device(&DeviceDescriptor {
            required_limits: Limits::downlevel_webgl2_defaults().using_resolution(adapter.limits()),
            ..Default::default()
        })
        .await
        .map_err(super::error)?;
    let mut config = surface
        .get_default_config(&adapter, 1, 1)
        .ok_or("no surface format")?;
    if let Some(format) = surface
        .get_capabilities(&adapter)
        .formats
        .into_iter()
        .find(|f| matches!(f, TextureFormat::Rgba8Unorm | TextureFormat::Bgra8Unorm))
    {
        config.format = format;
    }
    config.width = 0;
    Ok(SurfaceState {
        surface,
        device,
        queue,
        config,
    })
}
fn schedule() {
    VIEWS.with(|v| {
        if v.pending.replace(true) {
            return;
        }
        let callback = Closure::once_into_js(move || VIEWS.with(|views| views.draw()));
        if !web_sys::window()
            .is_some_and(|w| w.request_animation_frame(callback.unchecked_ref()).is_ok())
        {
            v.pending.set(false)
        }
    })
}
impl Views {
    fn update(&self, id: NodeId, change: impl FnOnce(&mut Pane)) {
        if let Some(entry) = self.panes.borrow().get(&id) {
            let mut pane = entry.borrow_mut();
            change(&mut pane);
            pane.dirty = true;
            schedule()
        }
    }
    fn draw(&self) {
        self.pending.set(false);
        let mut events = vec![];
        for (&id, entry) in self.panes.borrow().iter() {
            let mut pane = entry.borrow_mut();
            let Pane {
                renderer,
                gpu: Some(gpu),
                size,
                scale,
                hidden,
                dirty,
                started,
            } = &mut *pane
            else {
                continue;
            };
            if *hidden || !*dirty || size.0 == 0 || size.1 == 0 {
                continue;
            }
            if (gpu.config.width, gpu.config.height) != *size {
                (gpu.config.width, gpu.config.height) = *size;
                gpu.surface.configure(&gpu.device, &gpu.config);
            }
            let image = match gpu.surface.get_current_texture() {
                CurrentSurfaceTexture::Success(t) | CurrentSurfaceTexture::Suboptimal(t) => t,
                CurrentSurfaceTexture::Outdated
                | CurrentSurfaceTexture::Lost
                | CurrentSurfaceTexture::Timeout => {
                    gpu.config.width = 0;
                    schedule();
                    continue;
                }
                _ => continue,
            };
            let target = image.texture.create_view(&Default::default());
            let mut encoder = gpu.device.create_command_encoder(&Default::default());
            let mut emitted = vec![];
            let mut frame = GpuFrame::new(GpuFrameParts::new(
                &gpu.device,
                &gpu.queue,
                &target,
                gpu.config.format,
                *size,
                *scale,
                started.elapsed(),
                &mut encoder,
                &mut emitted,
            ));
            renderer.render(&mut frame);
            let callbacks = frame.take_on_gpu_done();
            gpu.queue.submit([encoder.finish()]);
            gpu.queue.present(image);
            if !callbacks.is_empty() {
                gpu.queue.on_submitted_work_done(move || {
                    for cb in callbacks {
                        cb()
                    }
                })
            }
            events.extend(emitted.into_iter().map(|e| (id, e)));
            *dirty = renderer.animating();
            if *dirty {
                schedule()
            }
        }
        if let Some(sink) = self.sink.borrow().as_ref() {
            for (id, e) in events {
                sink(id, e.name, e.data)
            }
        }
    }
}
impl WebGpuViews for Views {
    fn clear(&self) {
        self.panes.borrow_mut().clear()
    }
    fn set(&self, id: NodeId, source: Option<GpuSource>) {
        let Some(renderer) = source.as_ref().and_then(make_renderer) else {
            self.panes.borrow_mut().remove(&id);
            return;
        };
        let entry = Rc::new(RefCell::new(Pane {
            renderer,
            gpu: None,
            size: (0, 0),
            scale: 1.,
            hidden: false,
            dirty: true,
            started: nsh_core::time::Instant::now(),
        }));
        let weak = Rc::downgrade(&entry);
        self.panes.borrow_mut().insert(id, entry);
        wasm_bindgen_futures::spawn_local(async move {
            let result = open(id).await;
            if let Some(entry) = weak.upgrade() {
                match result {
                    Ok(gpu) => {
                        let mut p = entry.borrow_mut();
                        p.renderer
                            .prepare(&GpuContext::new(&gpu.device, &gpu.queue));
                        p.gpu = Some(gpu);
                        schedule()
                    }
                    Err(e) => web_sys::console::warn_1(&e.into()),
                }
            }
        });
    }
    fn set_props(&self, id: NodeId, props: &[(Arc<str>, Option<JsonValue>)]) {
        self.update(id, |p| {
            for (name, value) in props {
                p.renderer.set_prop(name, value.as_ref())
            }
        })
    }
    fn set_size(&self, id: NodeId, width: u32, height: u32, scale: f32) {
        self.update(id, |p| {
            p.size = (width, height);
            p.scale = scale
        })
    }
    fn set_hidden(&self, id: NodeId, hidden: bool) {
        self.update(id, |p| p.hidden = hidden)
    }
    fn set_event_sink(&self, sink: EventSink) {
        self.sink.replace(Some(sink));
    }
    fn set_animated(&self, id: NodeId, name: &str, value: AnimatedPropValue) {
        self.update(id, |p| match value {
            AnimatedPropValue::Number(n) => p.renderer.set_animated_number(name, n),

            AnimatedPropValue::Color(c) => p.renderer.set_prop(
                name,
                Some(&JsonValue::from(format!("#{:08x}", c.rotate_left(8)))),
            ),
            _ => (),
        })
    }
}
