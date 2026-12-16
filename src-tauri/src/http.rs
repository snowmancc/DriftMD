//! A small HTTPS client on top of Windows' own WinHTTP, for the one feature
//! that goes online (turning a YouTube video into a note). Proxy settings,
//! certificates and compression are Windows' own.

/// The response to a request: status code and body.
pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Response {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).to_string()
    }
}

/// `https://host/path?query` split into host and the rest.
fn split_url(url: &str) -> Result<(String, String), String> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| "只支援 https 網址".to_string())?;
    let (host, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    if host.is_empty() || host.contains(['@', ' ']) {
        return Err("無效的網址".to_string());
    }
    Ok((host.to_string(), path.to_string()))
}

#[cfg(windows)]
pub fn request(method: &str, url: &str, headers: &[(&str, &str)], body: Option<&[u8]>) -> Result<Response, String> {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Networking::WinHttp::*;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }
    struct Handle(*mut c_void);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: a handle WinHTTP gave us, closed once.
                unsafe { WinHttpCloseHandle(self.0) };
            }
        }
    }
    fn fail(what: &str) -> String {
        let code = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
        match code {
            12007 => "找不到伺服器，請確認網路連線".to_string(),
            12029 | 12030 => "無法連線到伺服器，請確認網路連線".to_string(),
            12002 => "連線逾時".to_string(),
            _ => format!("{what}失敗（錯誤碼 {code}）"),
        }
    }

    let (host, path) = split_url(url)?;
    let agent = wide("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36");
    let host_w = wide(&host);
    let path_w = wide(&path);
    let method_w = wide(method);
    // SAFETY: every pointer passed below points at a live, NUL-terminated
    // buffer owned by this function, and every handle is checked before use.
    unsafe {
        let session = Handle(WinHttpOpen(agent.as_ptr(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, null(), null(), 0));
        if session.0.is_null() {
            return Err(fail("開啟連線"));
        }
        let decompress: u32 = 0x1 | 0x2; // gzip and deflate
        WinHttpSetOption(session.0, WINHTTP_OPTION_DECOMPRESSION, &decompress as *const u32 as *const c_void, 4);
        let connect = Handle(WinHttpConnect(session.0, host_w.as_ptr(), INTERNET_DEFAULT_HTTPS_PORT, 0));
        if connect.0.is_null() {
            return Err(fail("連線"));
        }
        let request = Handle(WinHttpOpenRequest(
            connect.0,
            method_w.as_ptr(),
            path_w.as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE,
        ));
        if request.0.is_null() {
            return Err(fail("建立請求"));
        }
        let header_text: String = headers.iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect();
        let header_w: Vec<u16> = header_text.encode_utf16().collect();
        let (data, len) = match body {
            Some(b) => (b.as_ptr() as *const c_void, b.len() as u32),
            None => (null(), 0),
        };
        let header_ptr = if header_w.is_empty() { null() } else { header_w.as_ptr() };
        if WinHttpSendRequest(request.0, header_ptr, header_w.len() as u32, data, len, len, 0) == 0 {
            return Err(fail("送出請求"));
        }
        if WinHttpReceiveResponse(request.0, null_mut()) == 0 {
            return Err(fail("接收回應"));
        }
        let mut status: u32 = 0;
        let mut size: u32 = 4;
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            &mut status as *mut u32 as *mut c_void,
            &mut size,
            null_mut(),
        );
        let mut out = Vec::new();
        loop {
            let mut available: u32 = 0;
            if WinHttpQueryDataAvailable(request.0, &mut available) == 0 {
                return Err(fail("讀取回應"));
            }
            if available == 0 {
                break;
            }
            let start = out.len();
            out.resize(start + available as usize, 0);
            let mut read: u32 = 0;
            if WinHttpReadData(request.0, out[start..].as_mut_ptr() as *mut c_void, available, &mut read) == 0 {
                return Err(fail("讀取回應"));
            }
            out.truncate(start + read as usize);
            // Responses this feature asks for are small; stop a runaway one.
            if out.len() > 50 * 1024 * 1024 {
                return Err("回應過大".to_string());
            }
        }
        Ok(Response { status: status as u16, body: out })
    }
}

#[cfg(not(windows))]
pub fn request(_method: &str, url: &str, _headers: &[(&str, &str)], _body: Option<&[u8]>) -> Result<Response, String> {
    split_url(url)?;
    Err("這個版本只在 Windows 上支援連線到 YouTube".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_are_split_into_host_and_path() {
        assert_eq!(
            split_url("https://www.youtube.com/watch?v=abc").unwrap(),
            ("www.youtube.com".to_string(), "/watch?v=abc".to_string())
        );
        assert_eq!(split_url("https://example.com").unwrap().1, "/");
        assert!(split_url("http://example.com/").is_err());
        assert!(split_url("https:///x").is_err());
    }
}
