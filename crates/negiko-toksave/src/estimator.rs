//! Sixteenths of a token. One byte scan, no vocabulary or allocation.
pub fn estimate_tokens(text: &str) -> u64 {
    let mut units = 0u64;
    let mut run = 0;
    let mut encoded = false;
    let mut hex = true;
    let mut operators = 0;
    for b in text.bytes().chain([0]) {
        if b.is_ascii_alphanumeric() || matches!(b, b'_' | b'+' | b'/') {
            run += 1;
            encoded |= b.is_ascii_digit() || matches!(b, b'+' | b'/');
            hex &= b.is_ascii_hexdigit();
            operators += u64::from(matches!(b, b'+' | b'/'));
            continue;
        }
        units += if run >= 32 && operators < run / 2 && (hex || encoded || run >= 64) {
            run * 5
        } else {
            run * 4 + operators * 4
        };
        run = 0;
        hex = true;
        operators = 0;
        encoded = false;
        units += match b {
            0 | 128..=191 => 0,
            192.. => 24,
            b' ' | b'\t' => 3,
            _ => 8,
        };
    }
    units.div_ceil(16)
}
pub fn estimate_json_tokens(value: &serde_json::Value) -> u64 {
    estimate_tokens(&value.to_string())
}
