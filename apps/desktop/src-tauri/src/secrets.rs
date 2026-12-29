use keyring::{Entry, Error as KeyringError};

const SERVICE_NAME: &str = "com.mora.desktop";

fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty()
        || key.len() > 64
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
    {
        return Err("Invalid secret key".to_string());
    }
    Ok(())
}

pub fn set_secret(key: &str, value: &str) -> Result<(), String> {
    validate_key(key)?;
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("Keyring init failed: {e}"))?;
    entry
        .set_password(value)
        .map_err(|e| format!("Failed to save credential securely: {e}"))
}

pub fn get_secret(key: &str) -> Result<Option<String>, String> {
    validate_key(key)?;
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("Keyring init failed: {e}"))?;
    match entry.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read credential: {e}")),
    }
}

pub fn has_secret(key: &str) -> Result<bool, String> {
    Ok(get_secret(key)?.map(|s| !s.is_empty()).unwrap_or(false))
}

pub fn delete_secret(key: &str) -> Result<(), String> {
    validate_key(key)?;
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("Keyring init failed: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete credential: {e}")),
    }
}
