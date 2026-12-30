use thiserror::Error;
use uuid::Uuid;

pub const HEADER_LEN: usize = 17;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    PtyStdin = 0x01,
    PtyStdout = 0x02,
    ScreenSnapshot = 0x03,
}

#[derive(Debug, PartialEq, Eq, Error)]
pub enum FrameError {
    #[error("expected 17-byte frame header, got {0} bytes")]
    ShortHeader(usize),
    #[error("unknown binary frame kind {0:#04x}")]
    UnknownKind(u8),
}

impl TryFrom<u8> for FrameKind {
    type Error = FrameError;
    fn try_from(byte: u8) -> Result<Self, Self::Error> {
        match byte {
            1 => Ok(Self::PtyStdin),
            2 => Ok(Self::PtyStdout),
            3 => Ok(Self::ScreenSnapshot),
            other => Err(FrameError::UnknownKind(other)),
        }
    }
}

/// One WebSocket message. The payload borrows the original receive buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BinaryFrame<'a> {
    pub kind: FrameKind,
    pub session_id: Uuid,
    pub payload: &'a [u8],
}

impl<'a> BinaryFrame<'a> {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(HEADER_LEN + self.payload.len());
        out.push(self.kind as u8);
        out.extend_from_slice(self.session_id.as_bytes());
        out.extend_from_slice(self.payload);
        out
    }

    pub fn decode(bytes: &'a [u8]) -> Result<Self, FrameError> {
        let (header, payload) = bytes
            .split_at_checked(HEADER_LEN)
            .ok_or(FrameError::ShortHeader(bytes.len()))?;
        let kind = FrameKind::try_from(header[0])?;
        let mut id = [0; 16];
        id.copy_from_slice(&header[1..]);
        Ok(Self {
            kind,
            session_id: Uuid::from_bytes(id),
            payload,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_order_and_raw_payload() {
        for (byte, kind) in [
            (1, FrameKind::PtyStdin),
            (2, FrameKind::PtyStdout),
            (3, FrameKind::ScreenSnapshot),
        ] {
            let mut raw = vec![byte];
            raw.extend(0..16);
            for payload in [&[][..], &[0xff, 0, 27, 0xc0]] {
                raw.extend_from_slice(payload);
                let frame = BinaryFrame {
                    kind,
                    session_id: Uuid::from_u128(0x000102030405060708090a0b0c0d0e0f),
                    payload,
                };
                assert_eq!(frame.encode(), raw);
                assert_eq!(BinaryFrame::decode(&raw), Ok(frame));
            }
        }
    }

    #[test]
    fn rejects_all_truncations_and_unknown_discriminants() {
        for len in 0..17 {
            assert_eq!(
                BinaryFrame::decode(&[1; 17][..len]),
                Err(FrameError::ShortHeader(len))
            );
        }
        for byte in (4..=255).chain([0]) {
            assert_eq!(
                BinaryFrame::decode(&[byte; 17]),
                Err(FrameError::UnknownKind(byte))
            );
        }
    }
}
