//! Local dataset catalog loaded from a JSON file. Empty datasets are errors,
//! never replaced with synthetic fallback records.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DatasetError {
    #[error("failed to read dataset file {path}: {source}")]
    Read {
        path: String,
        source: std::io::Error,
    },
    #[error("dataset file is not valid JSON: {0}")]
    Parse(String),
    #[error("dataset file must contain at least one dataset")]
    EmptyCatalog,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatasetRecordSet {
    pub slug: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub records: Vec<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct DatasetCatalog {
    pub datasets: BTreeMap<String, DatasetRecordSet>,
    pub topics: Vec<String>,
    pub description: String,
    pub catalog_digest: String,
}

#[derive(Debug, Deserialize)]
struct CatalogFile {
    #[serde(default)]
    description: String,
    #[serde(default)]
    topics: Vec<String>,
    #[serde(default)]
    datasets: CatalogDatasets,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum CatalogDatasets {
    List(Vec<DatasetRecordSet>),
    Map(BTreeMap<String, DatasetMapEntry>),
}

impl Default for CatalogDatasets {
    fn default() -> Self {
        CatalogDatasets::List(Vec::new())
    }
}

#[derive(Debug, Deserialize)]
struct DatasetMapEntry {
    #[serde(default)]
    title: String,
    #[serde(default)]
    topics: Vec<String>,
    #[serde(default)]
    records: Vec<serde_json::Value>,
}

impl DatasetCatalog {
    pub fn load(path: &Path) -> Result<Self, DatasetError> {
        let raw = fs::read(path).map_err(|source| DatasetError::Read {
            path: path.display().to_string(),
            source,
        })?;
        Self::from_bytes(&raw)
    }

    pub fn from_bytes(raw: &[u8]) -> Result<Self, DatasetError> {
        let parsed: CatalogFile =
            serde_json::from_slice(raw).map_err(|e| DatasetError::Parse(e.to_string()))?;
        let mut datasets = BTreeMap::new();
        match parsed.datasets {
            CatalogDatasets::List(list) => {
                for item in list {
                    if item.slug.trim().is_empty() {
                        return Err(DatasetError::Parse("dataset slug is required".into()));
                    }
                    datasets.insert(item.slug.clone(), item);
                }
            }
            CatalogDatasets::Map(map) => {
                for (slug, entry) in map {
                    datasets.insert(
                        slug.clone(),
                        DatasetRecordSet {
                            slug,
                            title: entry.title,
                            topics: entry.topics,
                            records: entry.records,
                        },
                    );
                }
            }
        }
        if datasets.is_empty() {
            return Err(DatasetError::EmptyCatalog);
        }

        let mut topics = parsed.topics;
        if topics.is_empty() {
            for ds in datasets.values() {
                for topic in &ds.topics {
                    if !topics.contains(topic) {
                        topics.push(topic.clone());
                    }
                }
            }
        }

        let digest = format!("sha256:{}", hex::encode(Sha256::digest(raw)));
        Ok(Self {
            datasets,
            topics,
            description: parsed.description,
            catalog_digest: digest,
        })
    }

    pub fn dataset_count(&self) -> u64 {
        self.datasets.len() as u64
    }

    pub fn get(&self, slug: &str) -> Option<&DatasetRecordSet> {
        self.datasets.get(slug)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DatasetLookup {
    Missing,
    Empty,
    Ready,
}

impl DatasetCatalog {
    pub fn lookup_status(&self, slug: &str) -> DatasetLookup {
        match self.get(slug) {
            None => DatasetLookup::Missing,
            Some(ds) if ds.records.is_empty() => DatasetLookup::Empty,
            Some(_) => DatasetLookup::Ready,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "description": "sample",
      "datasets": [
        {"slug": "inventory-precision-parts", "title": "Inventory", "topics": ["inventory"], "records": [{"sku": "A", "qty": 2}]},
        {"slug": "empty-catalog", "title": "Empty", "topics": ["catalog"], "records": []}
      ]
    }"#;

    #[test]
    fn loads_records_and_detects_empty_or_missing() {
        let catalog = DatasetCatalog::from_bytes(SAMPLE.as_bytes()).unwrap();
        assert_eq!(catalog.dataset_count(), 2);
        assert_eq!(
            catalog.lookup_status("inventory-precision-parts"),
            DatasetLookup::Ready
        );
        assert_eq!(catalog.lookup_status("empty-catalog"), DatasetLookup::Empty);
        assert_eq!(catalog.lookup_status("missing"), DatasetLookup::Missing);
        assert!(catalog.catalog_digest.starts_with("sha256:"));
        assert_eq!(catalog.catalog_digest.len(), 7 + 64);
        assert!(catalog.topics.contains(&"inventory".to_string()));
    }

    #[test]
    fn rejects_catalog_with_no_datasets() {
        let err = DatasetCatalog::from_bytes(br#"{"datasets":[]}"#).unwrap_err();
        assert!(matches!(err, DatasetError::EmptyCatalog));
    }
}
