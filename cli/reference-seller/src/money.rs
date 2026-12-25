//! Integer-only XRPL drops and Base micro-USDC amounts.
//! 1 XRP = 1_000_000 drops. 1 USDC = 1_000_000 micro-USDC.

use serde::{Deserialize, Serialize};
use std::fmt;

pub const DROPS_PER_XRP: u64 = 1_000_000;
pub const MICROS_PER_USDC: u64 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Drops(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct UsdcMicro(pub u64);

impl Drops {
    pub const ZERO: Self = Drops(0);

    pub fn as_u64(self) -> u64 {
        self.0
    }

    pub fn checked_add(self, other: Self) -> Option<Self> {
        self.0.checked_add(other.0).map(Drops)
    }
}

impl UsdcMicro {
    pub const ZERO: Self = UsdcMicro(0);

    pub fn as_u64(self) -> u64 {
        self.0
    }

    pub fn checked_add(self, other: Self) -> Option<Self> {
        self.0.checked_add(other.0).map(UsdcMicro)
    }
}

impl fmt::Display for Drops {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} drops", self.0)
    }
}

impl fmt::Display for UsdcMicro {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} micro-USDC", self.0)
    }
}

/// Formats drops as a 6-decimal XRP string using integer division only.
pub fn format_xrp_from_drops(drops: u64) -> String {
    format_fixed(drops, 6)
}

/// Formats micro-USDC as a USDC display string using integer division only.
pub fn format_usdc_from_micro(micros: u64) -> String {
    let whole = micros / 1_000_000;
    let frac = micros % 1_000_000;
    if frac % 10_000 == 0 {
        format!("{whole}.{:02}", frac / 10_000)
    } else {
        format_fixed(micros, 6)
    }
}

fn format_fixed(units: u64, decimals: u32) -> String {
    let scale = 10u64.pow(decimals);
    let whole = units / scale;
    let frac = units % scale;
    format!("{whole}.{frac:0width$}", width = decimals as usize)
}

/// Parses a base-10 unsigned integer. Rejects signs, decimals, and whitespace.
pub fn parse_u64_strict(raw: &str) -> Option<u64> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_without_floats() {
        assert_eq!(format_xrp_from_drops(500_000), "0.500000");
        assert_eq!(format_xrp_from_drops(1_000_000), "1.000000");
        assert_eq!(format_xrp_from_drops(1), "0.000001");
        assert_eq!(format_usdc_from_micro(250_000), "0.25");
        assert_eq!(format_usdc_from_micro(500_000), "0.50");
        assert_eq!(format_usdc_from_micro(1), "0.000001");
        assert_eq!(format_usdc_from_micro(0), "0.00");
    }

    #[test]
    fn checked_add_detects_overflow() {
        assert_eq!(Drops(u64::MAX).checked_add(Drops(1)), None);
        assert_eq!(
            UsdcMicro(10).checked_add(UsdcMicro(5)).unwrap().as_u64(),
            15
        );
    }

    #[test]
    fn parse_u64_strict_rejects_floats_and_signs() {
        assert_eq!(parse_u64_strict("500000"), Some(500_000));
        assert_eq!(parse_u64_strict("0"), Some(0));
        assert_eq!(parse_u64_strict("1.5"), None);
        assert_eq!(parse_u64_strict("-1"), None);
        assert_eq!(parse_u64_strict("+2"), None);
        assert_eq!(parse_u64_strict(" 3"), None);
        assert_eq!(parse_u64_strict(""), None);
    }
}
