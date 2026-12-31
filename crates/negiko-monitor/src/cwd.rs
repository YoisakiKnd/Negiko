use std::path::PathBuf;

#[cfg(target_os = "linux")]
pub fn process_cwd(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

#[cfg(target_os = "macos")]
pub fn process_cwd(pid: u32) -> Option<PathBuf> {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    let pid = i32::try_from(pid).ok().filter(|p| *p > 0)?;
    let mut info = std::mem::MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
    let size = std::mem::size_of_val(&info) as i32;
    // SAFETY: the flavor consumes exactly this C struct, writable for size bytes.
    let n = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if n != size {
        return None;
    }
    // SAFETY: zero-initialized plain C data and a full successful read above.
    let path = unsafe { info.assume_init() }.pvi_cdir.vip_path;
    let bytes: Vec<_> = path
        .into_iter()
        .flatten()
        .take_while(|c| *c != 0)
        .map(|c| c as u8)
        .collect();
    (!bytes.is_empty() && bytes.len() < 1024).then(|| PathBuf::from(OsString::from_vec(bytes)))
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn process_cwd(_: u32) -> Option<PathBuf> {
    None
}
