//! Self-trust for the bundled IP-entry certificate.
//!
//! The VPS nginx serves a self-signed IP-SAN certificate on the no-SNI default 443 block
//! (the App reaches the VPS IP entry without SNI, which is what slips past the
//! home-line middlebox that RSTs small ClientHellos carrying a home-family SNI).
//!
//! On every machine the App installs that certificate into the *current user* root store
//! so the rustls and WebView2 legs both trust the IP entry -- no admin UAC, no external
//! script, no dialog. CertAddCertificateContextToStore pops a modal "Security Warning"
//! confirmation for self-signed roots and blocks startup; the *Encoded* variant is silent
//! and writes the store blob in the format the store view expects.
pub fn ensure_user_root_cert() {
    use windows_sys::Win32::Security::Cryptography::{
        CertAddEncodedCertificateToStore, CertCloseStore, CertOpenSystemStoreW,
    };
    const CERT_DER: &[u8] = include_bytes!("../certs/piik-ip-cert.der");
    const CERT_X509_ASN_ENCODING: u32 = 0x0000_0001;
    const CERT_STORE_ADD_ALWAYS: u32 = 4;
    let name: Vec<u16> = "Root\0".encode_utf16().collect();
    unsafe {
        let store = CertOpenSystemStoreW(0, name.as_ptr());
        if store.is_null() {
            return;
        }
        // Failure here is non-fatal: TLS then falls back to whatever roots the machine
        // already trusts, exactly as before this feature existed.
        let _ = CertAddEncodedCertificateToStore(
            store,
            CERT_X509_ASN_ENCODING,
            CERT_DER.as_ptr(),
            CERT_DER.len() as u32,
            CERT_STORE_ADD_ALWAYS,
            std::ptr::null_mut(),
        );
        CertCloseStore(store, 0);
    }
}