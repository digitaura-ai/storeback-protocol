use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardLimits {
    pub max_tool_depth: usize,
    pub max_cost_usd: f64,
}

impl Default for GuardLimits {
    fn default() -> Self {
        Self {
            max_tool_depth: 10,
            max_cost_usd: 2.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardTracker {
    pub current_depth: usize,
    pub accumulated_cost_usd: f64,
    pub limits: GuardLimits,
}

impl GuardTracker {
    pub fn new(limits: GuardLimits) -> Self {
        Self {
            current_depth: 0,
            accumulated_cost_usd: 0.0,
            limits,
        }
    }

    pub fn increment_depth(&mut self) -> Result<(), String> {
        self.current_depth += 1;
        if self.current_depth > self.limits.max_tool_depth {
            return Err(format!(
                "Hard Guard Triggered: Tool recursion depth limit exceeded ({} > {})",
                self.current_depth, self.limits.max_tool_depth
            ));
        }
        Ok(())
    }

    pub fn add_cost(&mut self, cost_usd: f64) -> Result<(), String> {
        self.accumulated_cost_usd += cost_usd;
        if self.accumulated_cost_usd > self.limits.max_cost_usd {
            return Err(format!(
                "Hard Guard Triggered: Session spend limit exceeded (${:.4} > ${:.4})",
                self.accumulated_cost_usd, self.limits.max_cost_usd
            ));
        }
        Ok(())
    }

    pub fn reset(&mut self) {
        self.current_depth = 0;
        self.accumulated_cost_usd = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_depth_limit() {
        let limits = GuardLimits { max_tool_depth: 2, max_cost_usd: 1.0 };
        let mut tracker = GuardTracker::new(limits);
        assert!(tracker.increment_depth().is_ok());
        assert!(tracker.increment_depth().is_ok());
        assert!(tracker.increment_depth().is_err());
    }
}
