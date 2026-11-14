use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingDraftAction {
    pub id: String,
    pub action_type: String,
    pub title: String,
    pub summary: String,
    pub payload: serde_json::Value,
    pub created_at: u64,
    pub status: String, // "draft", "approved", "rejected"
    pub signature: Option<String>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct StageDraftGate {
    pub pending_drafts: HashMap<String, PendingDraftAction>,
}

impl StageDraftGate {
    pub fn new() -> Self {
        Self {
            pending_drafts: HashMap::new(),
        }
    }

    /// Enforces that any outbound AI-generated action enters StageDraftGate in 'draft' status.
    pub fn stage_action(
        &mut self,
        id: String,
        action_type: String,
        title: String,
        summary: String,
        payload: serde_json::Value,
        created_at: u64,
    ) -> PendingDraftAction {
        let draft = PendingDraftAction {
            id: id.clone(),
            action_type,
            title,
            summary,
            payload,
            created_at,
            status: "draft".to_string(),
            signature: None,
        };
        self.pending_drafts.insert(id, draft.clone());
        draft
    }

    /// Returns all actions currently requiring human approval.
    pub fn list_pending(&self) -> Vec<PendingDraftAction> {
        self.pending_drafts
            .values()
            .filter(|d| d.status == "draft")
            .cloned()
            .collect()
    }

    /// Explicit human sign-off method. Signs and transitions action from 'draft' to 'approved'.
    pub fn approve_action(&mut self, draft_id: &str, signer_id: &str) -> Result<PendingDraftAction, String> {
        if let Some(draft) = self.pending_drafts.get_mut(draft_id) {
            if draft.status != "draft" {
                return Err(format!("Action {} is not in draft state (current: {})", draft_id, draft.status));
            }
            draft.status = "approved".to_string();
            draft.signature = Some(format!("signed_by:{}:at:{}", signer_id, draft.created_at));
            Ok(draft.clone())
        } else {
            Err(format!("Draft action {} not found", draft_id))
        }
    }

    /// Reject an action. Transitions status to 'rejected'.
    pub fn reject_action(&mut self, draft_id: &str) -> Result<PendingDraftAction, String> {
        if let Some(draft) = self.pending_drafts.get_mut(draft_id) {
            draft.status = "rejected".to_string();
            Ok(draft.clone())
        } else {
            Err(format!("Draft action {} not found", draft_id))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_stage_draft_lifecycle() {
        let mut gate = StageDraftGate::new();
        let draft = gate.stage_action(
            "draft_001".to_string(),
            "mercury_invoice".to_string(),
            "Invoice #1042".to_string(),
            "AR Customer Invoice for $1,250.00".to_string(),
            json!({"amount": 1250.0}),
            1700000000,
        );

        assert_eq!(draft.status, "draft");
        assert_eq!(gate.list_pending().len(), 1);

        let approved = gate.approve_action("draft_001", "user_ethan").unwrap();
        assert_eq!(approved.status, "approved");
        assert!(approved.signature.unwrap().contains("user_ethan"));
        assert_eq!(gate.list_pending().len(), 0);
    }
}
