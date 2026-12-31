//! Aggregate CPU & memory counters without `sysinfo`.
//! Linux text reads have explicit byte caps; macOS & Windows use fixed-size structs.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Ticks {
    pub busy: u64,
    pub idle: u64,
    pub cores: usize,
}

#[derive(Default)]
pub(crate) struct Source {
    previous: Option<Ticks>,
    #[cfg(target_os = "macos")]
    machine: Option<Machine>,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
struct Machine {
    cores: usize,
    total: u64,
    page_size: u64,
}

pub(crate) struct Reading {
    pub cpu: f32,
    pub cores: usize,
    pub used: u64,
    pub total: u64,
}

impl Source {
    pub fn sample(&mut self) -> Option<Reading> {
        #[cfg(target_os = "macos")]
        let (ticks, used, total) = platform(&mut self.machine)?;
        #[cfg(not(target_os = "macos"))]
        let (ticks, used, total) = platform()?;
        if ticks.cores == 0 || total == 0 || used > total {
            return None;
        }
        let cpu = self
            .previous
            .replace(ticks)
            .map_or(0.0, |old| usage(old, ticks));
        Some(Reading {
            cpu,
            cores: ticks.cores,
            used,
            total,
        })
    }
}

pub(crate) fn usage(old: Ticks, new: Ticks) -> f32 {
    if old.cores != new.cores {
        return 0.0;
    }
    // Reset baseline safely on wrap-around / hotplug instead of reporting a 100% spike.
    let (Some(busy), Some(idle)) = (
        new.busy.checked_sub(old.busy),
        new.idle.checked_sub(old.idle),
    ) else {
        return 0.0;
    };
    let Some(total) = busy.checked_add(idle).filter(|total| *total > 0) else {
        return 0.0;
    };
    (busy as f64 / total as f64 * 100.0).clamp(0.0, 100.0) as f32
}

#[cfg(any(target_os = "linux", test))]
const CPU_BYTES: usize = 2048;
#[cfg(any(target_os = "linux", test))]
const MEMORY_BYTES: usize = 64 * 1024;

#[cfg(any(target_os = "linux", test))]
fn read_text(mut reader: impl std::io::Read, bytes: &mut [u8], first_line: bool) -> Option<&str> {
    let mut length = 0;
    loop {
        match reader.read(&mut bytes[length..]) {
            Ok(0) => return std::str::from_utf8(&bytes[..length]).ok(),
            Ok(count) => {
                let start = length;
                length += count;
                if first_line
                    && let Some(end) = bytes[start..length].iter().position(|byte| *byte == b'\n')
                {
                    return std::str::from_utf8(&bytes[..start + end]).ok();
                }
                if length == bytes.len() {
                    return None;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_cpu(text: &str, cores: usize) -> Option<Ticks> {
    let mut fields = text.split_ascii_whitespace();
    if fields.next()? != "cpu" || cores == 0 {
        return None;
    }
    let mut counters = [0u64; 8];
    for (index, counter) in counters.iter_mut().enumerate() {
        match fields.next() {
            Some(value) => *counter = value.parse().ok()?,
            None if index >= 4 => break,
            None => return None,
        }
    }
    let idle = counters[3].checked_add(counters[4])?;
    let busy = counters[..3]
        .iter()
        .chain(&counters[5..])
        .try_fold(0u64, |sum, n| sum.checked_add(*n))?;
    Some(Ticks { busy, idle, cores })
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_memory(text: &str) -> Option<(u64, u64)> {
    const NAMES: [&str; 7] = [
        "MemTotal",
        "MemAvailable",
        "MemFree",
        "Buffers",
        "Cached",
        "SReclaimable",
        "Shmem",
    ];
    let mut values = [None; NAMES.len()];
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let Some(index) = NAMES.iter().position(|name| *name == key) else {
            continue;
        };
        if values[index].is_some() {
            return None;
        }
        let mut parts = value.split_ascii_whitespace();
        let bytes = parts.next()?.parse::<u64>().ok()?.checked_mul(1024)?;
        if parts.next()? != "kB" || parts.next().is_some() {
            return None;
        }
        values[index] = Some(bytes);
    }
    let total = values[0]?;
    let available = match values[1] {
        Some(value) => value,
        None => values[2]?
            .checked_add(values[3]?)?
            .checked_add(values[4]?)?
            .checked_add(values[5].unwrap_or(0))?
            .saturating_sub(values[6].unwrap_or(0)),
    };
    Some((total.checked_sub(available)?, total))
}

#[cfg(target_os = "linux")]
fn platform() -> Option<(Ticks, u64, u64)> {
    let cores = unsafe { libc::sysconf(libc::_SC_NPROCESSORS_ONLN) };
    let cores = usize::try_from(cores).ok().filter(|cores| *cores > 0)?;
    let mut cpu = [0u8; CPU_BYTES + 1];
    let ticks = parse_cpu(
        read_text(std::fs::File::open("/proc/stat").ok()?, &mut cpu, true)?,
        cores,
    )?;
    let mut memory = [0u8; MEMORY_BYTES + 1];
    let (used, total) = parse_memory(read_text(
        std::fs::File::open("/proc/meminfo").ok()?,
        &mut memory,
        false,
    )?)?;
    Some((ticks, used, total))
}

#[cfg(target_os = "macos")]
const VM_REQUIRED_WORDS: u32 = ((std::mem::offset_of!(libc::vm_statistics64, internal_page_count)
    + std::mem::size_of::<libc::natural_t>())
    / std::mem::size_of::<libc::integer_t>()) as u32;

#[cfg(target_os = "macos")]
fn complete_vm_prefix(words: u32) -> bool {
    (VM_REQUIRED_WORDS..=libc::HOST_VM_INFO64_COUNT).contains(&words)
}

#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn platform(machine: &mut Option<Machine>) -> Option<(Ticks, u64, u64)> {
    unsafe extern "C" {
        fn mach_port_deallocate(
            task: libc::mach_port_t,
            name: libc::mach_port_t,
        ) -> libc::kern_return_t;
    }
    struct Host(libc::mach_port_t);
    impl Drop for Host {
        fn drop(&mut self) {
            #[allow(deprecated)]
            unsafe {
                mach_port_deallocate(libc::mach_task_self(), self.0);
            }
        }
    }
    let host = Host(unsafe { libc::mach_host_self() });
    if host.0 == 0 {
        return None;
    }
    unsafe {
        let mut cpu: libc::host_cpu_load_info = std::mem::zeroed();
        let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;
        if libc::host_statistics(
            host.0,
            libc::HOST_CPU_LOAD_INFO,
            (&mut cpu as *mut libc::host_cpu_load_info).cast(),
            &mut count,
        ) != libc::KERN_SUCCESS
            || count != libc::HOST_CPU_LOAD_INFO_COUNT
        {
            return None;
        }
        let info = match *machine {
            Some(info) => info,
            None => {
                let mut cores = 0u32;
                let mut size = std::mem::size_of_val(&cores);
                if libc::sysctlbyname(
                    c"hw.logicalcpu".as_ptr(),
                    (&mut cores as *mut u32).cast(),
                    &mut size,
                    std::ptr::null_mut(),
                    0,
                ) != 0
                    || size != std::mem::size_of_val(&cores)
                    || cores == 0
                {
                    return None;
                }
                let mut total = 0u64;
                let mut size = std::mem::size_of_val(&total);
                if libc::sysctlbyname(
                    c"hw.memsize".as_ptr(),
                    (&mut total as *mut u64).cast(),
                    &mut size,
                    std::ptr::null_mut(),
                    0,
                ) != 0
                    || size != std::mem::size_of_val(&total)
                    || total == 0
                {
                    return None;
                }
                let page_size = u64::try_from(libc::sysconf(libc::_SC_PAGESIZE))
                    .ok()
                    .filter(|size| *size > 0)?;
                let info = Machine {
                    cores: cores as usize,
                    total,
                    page_size,
                };
                *machine = Some(info);
                info
            }
        };
        let ticks = Ticks {
            busy: u64::from(cpu.cpu_ticks[0])
                + u64::from(cpu.cpu_ticks[1])
                + u64::from(cpu.cpu_ticks[3]),
            idle: u64::from(cpu.cpu_ticks[2]),
            cores: info.cores,
        };
        let mut vm: libc::vm_statistics64 = std::mem::zeroed();
        let mut count = libc::HOST_VM_INFO64_COUNT;
        let result = libc::host_statistics64(
            host.0,
            libc::HOST_VM_INFO64,
            (&mut vm as *mut libc::vm_statistics64).cast(),
            &mut count,
        );
        if result != libc::KERN_SUCCESS || !complete_vm_prefix(count) {
            return None;
        }
        let pages = u64::from(vm.internal_page_count)
            .saturating_sub(u64::from(vm.purgeable_count))
            .checked_add(u64::from(vm.wire_count))?
            .checked_add(u64::from(vm.compressor_page_count))?;
        let used = pages.checked_mul(info.page_size)?.min(info.total);
        Some((ticks, used, info.total))
    }
}

#[cfg(windows)]
fn platform() -> Option<(Ticks, u64, u64)> {
    #[derive(Default)]
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    impl FileTime {
        fn value(&self) -> u64 {
            u64::from(self.low) | (u64::from(self.high) << 32)
        }
    }
    #[repr(C)]
    struct Memory {
        length: u32,
        load: u32,
        total: u64,
        available: u64,
        total_page: u64,
        available_page: u64,
        total_virtual: u64,
        available_virtual: u64,
        extended: u64,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GlobalMemoryStatusEx(memory: *mut Memory) -> i32;
        fn GetActiveProcessorCount(group: u16) -> u32;
        fn GetActiveProcessorGroupCount() -> u16;
    }
    unsafe {
        if GetActiveProcessorGroupCount() != 1 {
            return None;
        }
        let mut idle = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        if GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0 {
            return None;
        }
        let ticks = Ticks {
            busy: kernel
                .value()
                .checked_sub(idle.value())?
                .checked_add(user.value())?,
            idle: idle.value(),
            cores: GetActiveProcessorCount(0xffff) as usize,
        };
        let mut memory: Memory = std::mem::zeroed();
        memory.length = std::mem::size_of::<Memory>() as u32;
        if GlobalMemoryStatusEx(&mut memory) == 0 {
            return None;
        }
        Some((
            ticks,
            memory.total.checked_sub(memory.available)?,
            memory.total,
        ))
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn platform() -> Option<(Ticks, u64, u64)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_deltas_handle_idle_busy_wrap_overflow_and_hotplug() {
        let old = Ticks {
            busy: 100,
            idle: 100,
            cores: 4,
        };
        assert_eq!(
            usage(
                old,
                Ticks {
                    busy: 125,
                    idle: 175,
                    cores: 4
                }
            ),
            25.0
        );
        assert_eq!(
            usage(
                old,
                Ticks {
                    busy: 100,
                    idle: 200,
                    cores: 4
                }
            ),
            0.0
        );
        assert_eq!(
            usage(
                old,
                Ticks {
                    busy: 200,
                    idle: 100,
                    cores: 4
                }
            ),
            100.0
        );
        assert_eq!(usage(old, old), 0.0);
        // Wrap-around returns 0.0 instead of 100% spike
        assert_eq!(
            usage(
                old,
                Ticks {
                    busy: 2,
                    idle: 150,
                    cores: 4
                }
            ),
            0.0
        );
        assert_eq!(
            usage(
                old,
                Ticks {
                    busy: 200,
                    idle: 200,
                    cores: 8
                }
            ),
            0.0
        );
        assert_eq!(
            usage(
                Ticks {
                    busy: 0,
                    idle: 0,
                    cores: 1
                },
                Ticks {
                    busy: u64::MAX,
                    idle: u64::MAX,
                    cores: 1
                }
            ),
            0.0
        );
    }

    #[test]
    fn linux_proc_stat_and_meminfo_parsing() {
        assert_eq!(
            parse_cpu("cpu 10 20 30 40 50 60 70 80 100 100", 8192),
            Some(Ticks {
                busy: 270,
                idle: 90,
                cores: 8192
            })
        );
        assert_eq!(
            parse_cpu("cpu 1 2 3 4", 1),
            Some(Ticks {
                busy: 6,
                idle: 4,
                cores: 1
            })
        );
        for bad in [
            "cpu0 1 2 3 4",
            "cpu 1 2 3",
            "cpu -1 2 3 4",
            "cpu 1 nope 3 4",
        ] {
            assert_eq!(parse_cpu(bad, 1), None, "{bad}");
        }
        assert_eq!(
            parse_memory("MemTotal: 100 kB\nMemAvailable: 25 kB\nOther: ignored"),
            Some((75 * 1024, 100 * 1024))
        );
        assert_eq!(
            parse_memory(
                "MemTotal: 100 kB\nMemFree: 10 kB\nBuffers: 5 kB\nCached: 20 kB\nSReclaimable: 3 kB\nShmem: 2 kB"
            ),
            Some((64 * 1024, 100 * 1024))
        );
        assert_eq!(parse_memory("MemTotal: 1 kB\nMemAvailable: 2 kB"), None);
        let mut cpu_buf = [0u8; CPU_BYTES + 1];
        assert_eq!(
            read_text(&b"cpu 1 2 3 4\nrest"[..], &mut cpu_buf, true),
            Some("cpu 1 2 3 4")
        );
        assert!(read_text(std::io::repeat(b'x'), &mut cpu_buf, false).is_none());
        let mut mem_buf = [0u8; MEMORY_BYTES + 1];
        assert_eq!(
            read_text(&b"MemTotal: 100 kB\n"[..], &mut mem_buf, false),
            Some("MemTotal: 100 kB\n")
        );
        assert!(read_text(std::io::repeat(b'x'), &mut mem_buf, false).is_none());
    }
}
