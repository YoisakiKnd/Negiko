//! macOS selected-PID snapshots via `proc_pidinfo`.
use super::{ProcessEntry, Record, label};

pub(crate) struct Clock {
    numerator: u32,
    denominator: u32,
}

impl Clock {
    #[allow(deprecated)]
    pub fn new() -> Option<Self> {
        let mut info: libc::mach_timebase_info = unsafe { std::mem::zeroed() };
        if unsafe { libc::mach_timebase_info(&mut info) } != libc::KERN_SUCCESS
            || info.numer == 0
            || info.denom == 0
        {
            return None;
        }
        Some(Self {
            numerator: info.numer,
            denominator: info.denom,
        })
    }

    fn milliseconds(&self, user: u64, system: u64) -> Option<u64> {
        let ticks = user.checked_add(system)?;
        u64::try_from(
            u128::from(ticks) * u128::from(self.numerator)
                / u128::from(self.denominator)
                / 1_000_000,
        )
        .ok()
    }
}

pub(crate) fn read(pid: u32, clock: &Clock) -> Option<Record> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    let mut info: libc::proc_taskallinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info);
    let read = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKALLINFO,
            0,
            (&mut info as *mut libc::proc_taskallinfo).cast(),
            size as i32,
        )
    };
    if read != size as i32 || info.pbsd.pbi_pid != pid {
        return None;
    }
    let milliseconds =
        clock.milliseconds(info.ptinfo.pti_total_user, info.ptinfo.pti_total_system)?;
    let start = info
        .pbsd
        .pbi_start_tvsec
        .checked_mul(1_000_000)?
        .checked_add(info.pbsd.pbi_start_tvusec)?;
    let raw = if info.pbsd.pbi_name[0] == 0 {
        &info.pbsd.pbi_comm[..]
    } else {
        &info.pbsd.pbi_name[..]
    };
    let bytes = unsafe { std::slice::from_raw_parts(raw.as_ptr().cast::<u8>(), raw.len()) };
    let end = bytes
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(bytes.len());
    let raw_name = String::from_utf8_lossy(&bytes[..end]);
    let name = label(pid, &raw_name);
    Some(Record {
        start,
        milliseconds,
        row: ProcessEntry {
            pid,
            name,
            cpu_percent: 0.0,
            memory_bytes: info.ptinfo.pti_resident_size,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_pid_is_readable_on_macos() {
        let clock = Clock::new().unwrap();
        let row = read(std::process::id(), &clock).unwrap();
        assert_eq!(row.row.pid, std::process::id());
        assert!(row.start > 0 && row.row.memory_bytes > 0);
        assert!(row.row.name.chars().count() <= crate::PROCESS_NAME_CHARS);
        assert!(!row.row.name.chars().any(char::is_control));
        assert!(read(0, &clock).is_none());
    }
}
