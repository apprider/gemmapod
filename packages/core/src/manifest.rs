use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::keys::{SigningKey, VerifyingKey};

#[derive(Debug, Error)]
pub enum ManifestError {
    #[error("cbor decode: {0}")]
    Decode(String),
    #[error("cbor encode: {0}")]
    Encode(String),
    #[error("signature verification failed")]
    BadSignature,
    #[error("invalid public key in manifest")]
    BadPublicKey,
    #[error("malformed signature")]
    BadSignatureBytes,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    /// Schema version. v=1 for now.
    pub v: u8,
    /// Stable pod id (e.g. "raj-card").
    pub id: String,
    /// Display name shown in the chat widget header.
    pub name: String,
    /// Short persona blurb.
    pub persona: String,
    /// System prompt seeded into every chat turn.
    pub system_prompt: String,
    /// Preferred model — optional; origin selects model from pod.toml at runtime.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Owner's Ed25519 public key (hex). Verification anchors to this.
    pub owner_pubkey: String,
    /// Transport configuration. JSON-shaped; the runtime interprets.
    pub transport: TransportSpec,
    /// Tools the pod is allowed to call.
    #[serde(default)]
    pub tools: Vec<ToolSpec>,
    /// Optional host/runtime event hooks. These are signed with the rest of
    /// the manifest so the origin can safely replay owner-authored UI events.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events: Option<PodEventsConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TransportSpec {
    /// Ordered list of transports to try: e.g. ["dartc", "fallback"].
    /// Accepts the legacy token "webrtc" as an alias for "dartc".
    #[serde(default)]
    pub preferred: Vec<String>,
    /// DARTC transport spec. Legacy `webrtc` key in CBOR/TOML deserializes here.
    #[serde(default, alias = "webrtc")]
    pub dartc: Option<DartcSpec>,
    #[serde(default)]
    pub direct: Option<DirectSpec>,
    #[serde(default)]
    pub fallback: Option<FallbackSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DartcSpec {
    pub signal_url: String,
    pub pod_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectSpec {
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FallbackSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PodEventsConfig {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub on_run_started: Vec<PodEventConfig>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub on_run_finished: Vec<PodEventConfig>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub enable_tools: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PodEventConfig {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

/// Wire-format: a CBOR-encoded `Manifest` payload alongside a detached
/// Ed25519 signature over those exact bytes.
#[derive(Debug, Serialize, Deserialize)]
struct SignedManifestWire {
    /// Detached signature bytes (64).
    sig: Vec<u8>,
    /// CBOR-encoded `Manifest`. Stored as bytes so the signature covers the
    /// canonical encoding the signer saw.
    payload: Vec<u8>,
}

pub struct SignedManifest {
    pub manifest: Manifest,
    pub payload_bytes: Vec<u8>,
    pub signature: [u8; 64],
}

impl SignedManifest {
    pub fn decode(bytes: &[u8]) -> Result<Self, ManifestError> {
        let wire: SignedManifestWire =
            ciborium::de::from_reader(bytes).map_err(|e| ManifestError::Decode(e.to_string()))?;
        if wire.sig.len() != 64 {
            return Err(ManifestError::BadSignatureBytes);
        }
        let mut sig = [0u8; 64];
        sig.copy_from_slice(&wire.sig);
        let manifest: Manifest = ciborium::de::from_reader(wire.payload.as_slice())
            .map_err(|e| ManifestError::Decode(e.to_string()))?;
        Ok(SignedManifest {
            manifest,
            payload_bytes: wire.payload,
            signature: sig,
        })
    }

    pub fn encode(&self) -> Result<Vec<u8>, ManifestError> {
        let wire = SignedManifestWire {
            sig: self.signature.to_vec(),
            payload: self.payload_bytes.clone(),
        };
        let mut out = Vec::with_capacity(self.payload_bytes.len() + 96);
        ciborium::ser::into_writer(&wire, &mut out)
            .map_err(|e| ManifestError::Encode(e.to_string()))?;
        Ok(out)
    }

    pub fn sign(manifest: Manifest, key: &SigningKey) -> Result<Self, ManifestError> {
        let mut payload = Vec::new();
        ciborium::ser::into_writer(&manifest, &mut payload)
            .map_err(|e| ManifestError::Encode(e.to_string()))?;
        let sig = key.sign(&payload);
        Ok(SignedManifest {
            manifest,
            payload_bytes: payload,
            signature: sig,
        })
    }

    pub fn verify(&self) -> Result<(), ManifestError> {
        let pk_bytes = hex::decode(&self.manifest.owner_pubkey)
            .map_err(|_| ManifestError::BadPublicKey)?;
        let verifier = VerifyingKey::from_bytes(&pk_bytes).map_err(|_| ManifestError::BadPublicKey)?;
        verifier
            .verify(&self.payload_bytes, &self.signature)
            .map_err(|_| ManifestError::BadSignature)
    }
}
