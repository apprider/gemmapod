//! End-to-end test of the manifest sign/verify/tamper round-trip in native
//! Rust. The WASM bindings are a thin wrapper around this same code, so
//! passing here gives us high confidence the in-browser flow is correct.

use gemmapod_core::testing::{
    generate_key, sign, sign_bytes, verify, verify_bytes, Manifest, TransportSpec,
};
use gemmapod_core::{PodEventConfig, PodEventsConfig};
use serde_json::json;

#[test]
fn sign_verify_roundtrip() {
    let (pk, sk) = generate_key();
    let manifest = Manifest {
        v: 1,
        id: "raj-card".into(),
        name: "raj-card".into(),
        persona: "test".into(),
        system_prompt: "be terse".into(),
        model: None,
        owner_pubkey: pk.clone(),
        transport: TransportSpec::default(),
        tools: vec![],
        events: None,
    };
    let bytes = sign(manifest.clone(), &sk).expect("sign");
    let recovered = verify(&bytes).expect("verify");
    assert_eq!(recovered.id, manifest.id);
    assert_eq!(recovered.owner_pubkey, pk);
}

#[test]
fn sign_verify_events_roundtrip() {
    let (pk, sk) = generate_key();
    let manifest = Manifest {
        v: 1,
        id: "raj-card".into(),
        name: "raj-card".into(),
        persona: "test".into(),
        system_prompt: "be visual".into(),
        model: None,
        owner_pubkey: pk,
        transport: TransportSpec::default(),
        tools: vec![],
        events: Some(PodEventsConfig {
            on_run_started: vec![PodEventConfig {
                name: "presentation.show".into(),
                value: Some(json!({
                    "title": "GemmaPod is thinking",
                    "items": ["Run Gemma", "Emit UI events"],
                    "status": "working"
                })),
            }],
            on_run_finished: vec![],
            enable_tools: vec!["show_presentation".into(), "react_companion".into()],
        }),
    };
    let bytes = sign(manifest, &sk).expect("sign");
    let recovered = verify(&bytes).expect("verify");
    let events = recovered.events.expect("events");
    assert_eq!(events.on_run_started[0].name, "presentation.show");
    assert_eq!(
        events.on_run_started[0].value.as_ref().unwrap()["title"],
        "GemmaPod is thinking"
    );
    assert_eq!(events.enable_tools, vec!["show_presentation", "react_companion"]);
}

#[test]
fn tampered_payload_rejected() {
    let (pk, sk) = generate_key();
    let manifest = Manifest {
        v: 1,
        id: "x".into(),
        name: "x".into(),
        persona: "x".into(),
        system_prompt: "x".into(),
        model: None,
        owner_pubkey: pk,
        transport: TransportSpec::default(),
        tools: vec![],
        events: None,
    };
    let mut bytes = sign(manifest, &sk).expect("sign");
    let idx = bytes.len() * 6 / 10;
    bytes[idx] ^= 0xff;
    assert!(
        verify(&bytes).is_err(),
        "verify must reject tampered manifest"
    );
}

#[test]
fn wrong_pubkey_rejected() {
    let (_pk1, sk1) = generate_key();
    let (pk2, _sk2) = generate_key();
    let manifest = Manifest {
        v: 1,
        id: "x".into(),
        name: "x".into(),
        persona: "x".into(),
        system_prompt: "x".into(),
        model: None,
        // Claim pk2 owns this, but sign with sk1 → verification anchored to
        // pk2 must reject the sk1-produced signature.
        owner_pubkey: pk2,
        transport: TransportSpec::default(),
        tools: vec![],
        events: None,
    };
    let bytes = sign(manifest, &sk1).expect("sign");
    assert!(verify(&bytes).is_err());
}

#[test]
fn arbitrary_bytes_can_be_signed_for_dartc() {
    let (pk, sk) = generate_key();
    let payload = br#"{"from":"alice","msg_id":"msg-1","topic":"dartc.hello"}"#;
    let sig = sign_bytes(payload, &sk).expect("sign bytes");

    verify_bytes(payload, &sig, &pk).expect("verify bytes");

    let mut tampered = payload.to_vec();
    tampered[10] ^= 0x01;
    assert!(verify_bytes(&tampered, &sig, &pk).is_err());
}

/// Old pods have `webrtc` baked into their signed CBOR. After the rename,
/// the new deserializer must still accept that key and populate the renamed
/// `dartc` field via `#[serde(alias = "webrtc")]`.
#[test]
fn old_webrtc_key_still_deserializes_into_dartc_field() {
    use ciborium::value::Value as CborValue;
    let (pk, sk) = generate_key();

    // Build a manifest CBOR map with the OLD `webrtc` key by hand.
    let webrtc_entry = CborValue::Map(vec![
        (CborValue::Text("signal_url".into()), CborValue::Text("wss://example/signal".into())),
        (CborValue::Text("pod_id".into()), CborValue::Text("legacy".into())),
    ]);
    let transport = CborValue::Map(vec![
        (CborValue::Text("preferred".into()), CborValue::Array(vec![CborValue::Text("webrtc".into())])),
        (CborValue::Text("webrtc".into()), webrtc_entry),
    ]);
    let manifest_cbor = CborValue::Map(vec![
        (CborValue::Text("v".into()), CborValue::Integer(1.into())),
        (CborValue::Text("id".into()), CborValue::Text("legacy".into())),
        (CborValue::Text("name".into()), CborValue::Text("legacy".into())),
        (CborValue::Text("persona".into()), CborValue::Text("x".into())),
        (CborValue::Text("system_prompt".into()), CborValue::Text("x".into())),
        (CborValue::Text("owner_pubkey".into()), CborValue::Text(pk.clone())),
        (CborValue::Text("transport".into()), transport),
        (CborValue::Text("tools".into()), CborValue::Array(vec![])),
    ]);

    let mut payload = Vec::new();
    ciborium::ser::into_writer(&manifest_cbor, &mut payload).expect("encode legacy");

    // Sign over those exact bytes via the public hex-keyed helper.
    // sign_bytes returns raw signature bytes (Vec<u8>), not a hex string.
    let sig_bytes = sign_bytes(&payload, &sk).expect("sign legacy payload");

    // Wrap into SignedManifestWire shape (sig + payload) and decode via the public path.
    let wire = CborValue::Map(vec![
        (CborValue::Text("sig".into()), CborValue::Bytes(sig_bytes)),
        (CborValue::Text("payload".into()), CborValue::Bytes(payload)),
    ]);
    let mut wire_bytes = Vec::new();
    ciborium::ser::into_writer(&wire, &mut wire_bytes).expect("encode wire");

    let recovered = verify(&wire_bytes).expect("legacy webrtc-keyed manifest must verify");
    assert_eq!(recovered.id, "legacy");
    let dartc = recovered.transport.dartc.expect("alias must route webrtc→dartc");
    assert_eq!(dartc.signal_url, "wss://example/signal");
}

/// New pods are signed with `dartc` and must round-trip cleanly.
#[test]
fn new_dartc_key_roundtrips() {
    let (pk, sk) = generate_key();
    let manifest = Manifest {
        v: 1,
        id: "fresh".into(),
        name: "fresh".into(),
        persona: "x".into(),
        system_prompt: "x".into(),
        model: None,
        owner_pubkey: pk,
        transport: TransportSpec {
            preferred: vec!["dartc".into()],
            dartc: Some(gemmapod_core::DartcSpec {
                signal_url: "wss://new/signal".into(),
                pod_id: "fresh".into(),
            }),
            direct: None,
            fallback: None,
        },
        tools: vec![],
        events: None,
    };
    let bytes = sign(manifest, &sk).expect("sign");
    let recovered = verify(&bytes).expect("verify");
    let dartc = recovered.transport.dartc.expect("dartc field present");
    assert_eq!(dartc.signal_url, "wss://new/signal");
}
