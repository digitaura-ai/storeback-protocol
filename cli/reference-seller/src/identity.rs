//! Ed25519 `did:key` identity generation, keyfile loading, and signing.
//!
//! `did:key` encoding: multicodec prefix `0xed 0x01` + 32-byte public key,
//! base58btc-encoded, then prefixed with `did:key:z`.

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

const ED25519_MULTICODEC: [u8; 2] = [0xed, 0x01];

#[derive(Debug, Error)]
pub enum IdentityError {
    #[error("failed to read keyfile {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("failed to write keyfile {path}: {source}")]
    Write {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("keyfile {0} is not valid JSON or hex seed material")]
    InvalidKeyfile(PathBuf),
    #[error("Ed25519 seed must be 32 bytes")]
    InvalidSeed,
    #[error("public key must be 32 bytes")]
    InvalidPublicKey,
    #[error("invalid did:key: {0}")]
    InvalidDid(String),
    #[error("signature must be 64 bytes encoded as hex or base64")]
    InvalidSignature,
}

#[derive(Clone)]
pub struct Identity {
    signing_key: SigningKey,
}

#[derive(Debug, Serialize, Deserialize)]
struct KeyfileJson {
    /// Hex-encoded 32-byte Ed25519 seed. Never log this field.
    secret_key_hex: String,
    #[serde(default)]
    public_key_hex: String,
    #[serde(default)]
    did: String,
}

impl Identity {
    pub fn generate() -> Self {
        Self {
            signing_key: SigningKey::generate(&mut OsRng),
        }
    }

    pub fn from_seed_bytes(seed: [u8; 32]) -> Self {
        Self {
            signing_key: SigningKey::from_bytes(&seed),
        }
    }

    pub fn from_seed_hex(seed_hex: &str) -> Result<Self, IdentityError> {
        let bytes = hex::decode(seed_hex.trim()).map_err(|_| IdentityError::InvalidSeed)?;
        let seed: [u8; 32] = bytes.try_into().map_err(|_| IdentityError::InvalidSeed)?;
        Ok(Self::from_seed_bytes(seed))
    }

    /// Loads an existing keyfile, or generates and writes a new identity when missing.
    pub fn load_or_create(path: &Path) -> Result<Self, IdentityError> {
        if path.exists() {
            Self::load(path)
        } else {
            let identity = Self::generate();
            identity.save(path)?;
            Ok(identity)
        }
    }

    pub fn load(path: &Path) -> Result<Self, IdentityError> {
        let raw = fs::read_to_string(path).map_err(|source| IdentityError::Read {
            path: path.to_path_buf(),
            source,
        })?;
        let trimmed = raw.trim();
        if trimmed.starts_with('{') {
            let parsed: KeyfileJson = serde_json::from_str(trimmed)
                .map_err(|_| IdentityError::InvalidKeyfile(path.to_path_buf()))?;
            Self::from_seed_hex(&parsed.secret_key_hex)
        } else {
            Self::from_seed_hex(trimmed)
                .map_err(|_| IdentityError::InvalidKeyfile(path.to_path_buf()))
        }
    }

    pub fn save(&self, path: &Path) -> Result<(), IdentityError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|source| IdentityError::Write {
                    path: path.to_path_buf(),
                    source,
                })?;
            }
        }
        let body = KeyfileJson {
            secret_key_hex: hex::encode(self.signing_key.to_bytes()),
            public_key_hex: hex::encode(self.public_key_bytes()),
            did: self.did(),
        };
        let json = serde_json::to_string_pretty(&body).expect("keyfile JSON");
        fs::write(path, json + "\n").map_err(|source| IdentityError::Write {
            path: path.to_path_buf(),
            source,
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn public_key_bytes(&self) -> [u8; 32] {
        self.signing_key.verifying_key().to_bytes()
    }

    pub fn verifying_key(&self) -> VerifyingKey {
        self.signing_key.verifying_key()
    }

    pub fn did(&self) -> String {
        did_key_from_public_key(&self.public_key_bytes())
    }

    /// HMAC key derived from the node seed. Used only for `X-Storeback-Digest`.
    pub fn digest_key(&self) -> [u8; 32] {
        self.signing_key.to_bytes()
    }

    pub fn sign(&self, message: &[u8]) -> [u8; 64] {
        self.signing_key.sign(message).to_bytes()
    }

    pub fn sign_hex(&self, message: &[u8]) -> String {
        hex::encode(self.sign(message))
    }

    pub fn verify(did: &str, message: &[u8], signature: &str) -> Result<bool, IdentityError> {
        let public = public_key_from_did_key(did)?;
        let verifying =
            VerifyingKey::from_bytes(&public).map_err(|_| IdentityError::InvalidPublicKey)?;
        let sig_bytes = decode_signature(signature)?;
        let signature = Signature::from_bytes(&sig_bytes);
        Ok(verifying.verify(message, &signature).is_ok())
    }
}

pub fn did_key_from_public_key(public_key: &[u8; 32]) -> String {
    let mut material = Vec::with_capacity(34);
    material.extend_from_slice(&ED25519_MULTICODEC);
    material.extend_from_slice(public_key);
    format!("did:key:z{}", bs58::encode(material).into_string())
}

pub fn public_key_from_did_key(did: &str) -> Result<[u8; 32], IdentityError> {
    let encoded = did
        .strip_prefix("did:key:z")
        .ok_or_else(|| IdentityError::InvalidDid(did.to_string()))?;
    let decoded = bs58::decode(encoded)
        .into_vec()
        .map_err(|_| IdentityError::InvalidDid(did.to_string()))?;
    if decoded.len() != 34 || decoded[0] != 0xed || decoded[1] != 0x01 {
        return Err(IdentityError::InvalidDid(did.to_string()));
    }
    decoded[2..]
        .try_into()
        .map_err(|_| IdentityError::InvalidPublicKey)
}

pub fn decode_signature(signature: &str) -> Result<[u8; 64], IdentityError> {
    let trimmed = signature.trim();
    let bytes = if trimmed.len() == 128 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        hex::decode(trimmed).map_err(|_| IdentityError::InvalidSignature)?
    } else {
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, trimmed)
            .or_else(|_| {
                base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, trimmed)
            })
            .map_err(|_| IdentityError::InvalidSignature)?
    };
    bytes
        .try_into()
        .map_err(|_| IdentityError::InvalidSignature)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    const SEED_ONES: [u8; 32] = [1u8; 32];
    const EXPECTED_DID: &str = "did:key:z6Mkon3Necd6NkkyfoGoHxid2znGc59LU3K7mubaRcFbLfLX";
    const EXPECTED_PUB: &str = "8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c";

    #[test]
    fn did_key_uses_ed25519_multicodec_and_base58btc() {
        let identity = Identity::from_seed_bytes(SEED_ONES);
        assert_eq!(hex::encode(identity.public_key_bytes()), EXPECTED_PUB);
        assert_eq!(identity.did(), EXPECTED_DID);
        assert!(identity.did().starts_with("did:key:z"));

        let decoded = public_key_from_did_key(&identity.did()).unwrap();
        assert_eq!(decoded, identity.public_key_bytes());

        let mut material = vec![0xed, 0x01];
        material.extend_from_slice(&identity.public_key_bytes());
        assert_eq!(
            identity.did(),
            format!("did:key:z{}", bs58::encode(material).into_string())
        );
    }

    #[test]
    fn signs_and_verifies_canonical_announce_string() {
        let identity = Identity::from_seed_bytes(SEED_ONES);
        let canonical = "node_a|shop.node.storeback.io|sha256:abcd|1700000000";
        let sig_hex = identity.sign_hex(canonical.as_bytes());
        assert_eq!(
            sig_hex,
            "46a93fbd31be5cec8672bc22b0356b336aa7709a7e44c605e9e712dc971b3468efb0d00d630e30c6ac57fcfc22add6f6828b52364cb08dd84d3cb0da0ae06f0b"
        );
        assert!(Identity::verify(&identity.did(), canonical.as_bytes(), &sig_hex).unwrap());

        let sig_b64 = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            identity.sign(canonical.as_bytes()),
        );
        assert!(Identity::verify(&identity.did(), canonical.as_bytes(), &sig_b64).unwrap());
        assert!(!Identity::verify(&identity.did(), b"tampered", &sig_hex).unwrap());
    }

    #[test]
    fn generated_identity_is_not_hardcoded() {
        let a = Identity::generate();
        let b = Identity::generate();
        assert_ne!(a.did(), b.did());
        assert_ne!(a.public_key_bytes(), [0u8; 32]);
    }

    #[test]
    fn keyfile_roundtrip_does_not_require_cli_secrets() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("storeback-ref-seller-{nanos}.json"));
        let created = Identity::load_or_create(&path).unwrap();
        let loaded = Identity::load(&path).unwrap();
        assert_eq!(created.did(), loaded.did());
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("secret_key_hex"));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn rejects_non_ed25519_did_key() {
        assert!(public_key_from_did_key("did:key:zNotARealKey").is_err());
        assert!(public_key_from_did_key("did:web:example.com").is_err());
    }
}
