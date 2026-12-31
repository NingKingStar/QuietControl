const DEMO: &str = r#"<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline'"><title>QuietControl</title><style>body{background:#edf3fa;font:20px 'Microsoft YaHei UI';margin:8%}main{background:white;border-radius:14px;padding:36px;max-width:570px}button,input{font:inherit;padding:10px;border-radius:6px;border:1px solid #abc}button{background:#135dc1;color:white}output{display:block;margin-top:25px;color:#087053}</style><main><h2>QuietControl 离线检查</h2><label>备注 <input id=note maxlength=100></label> <button id=ok>确认</button><output id=result>尚未提交</output></main><script>let n=0;ok.onclick=()=>result.textContent='已确认 '+(++n)+' 次 '+note.value</script>"#;

// Browser URLs reach this module after normalization by its URL constructor.
// Compare complete authorities; no prefix or suffix matching of hostnames.
#[derive(Clone, PartialEq)]
pub(crate) enum Scope {
    Demo(String),
    Origin(String),
}
pub(crate) fn demo_address() -> String {
    let payload = DEMO
        .bytes()
        .map(|b| format!("%{b:02X}"))
        .collect::<String>();
    format!("data:text/html;charset=utf-8,{payload}")
}
fn origin(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty()
        || !authority
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:[]".contains(&c))
    {
        return None;
    }
    let safe = if let Some(v) = authority.strip_prefix('[') {
        let (address, tail) = v.split_once(']')?;
        address.parse::<std::net::Ipv6Addr>().is_ok()
            && (tail.is_empty()
                || tail
                    .strip_prefix(':')
                    .is_some_and(|p| p.parse::<u16>().is_ok()))
    } else {
        let (host, port) = authority
            .split_once(':')
            .map_or((authority, None), |(h, p)| (h, Some(p)));
        !host.is_empty()
            && !host.contains(['[', ']'])
            && port.is_none_or(|p| p.parse::<u16>().is_ok())
    };
    safe.then_some(&url[..8 + authority.len()])
}
impl Scope {
    pub(crate) fn new(url: &str) -> Option<Self> {
        if url.starts_with("data:") {
            return (url == demo_address()).then(|| Self::Demo(url.into()));
        }
        origin(url).map(|o| Self::Origin(o.to_owned()))
    }
    pub(crate) fn allows(&self, url: &str) -> bool {
        match self {
            Self::Demo(page) => url == page,
            Self::Origin(expected) => origin(url) == Some(expected.as_str()),
        }
    }
    pub(crate) fn label(&self) -> &str {
        match self {
            Self::Demo(_) => "demo",
            Self::Origin(o) => o,
        }
    }
    pub(crate) fn expected(&self) -> &str {
        match self {
            Self::Demo(d) | Self::Origin(d) => d,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_main_origin_excludes_private_parts() {
        let s = Scope::new("https://fixture.invalid/page?marker=fake#anchor").unwrap();
        assert_eq!(s.label(), "https://fixture.invalid");
        assert!(s.allows("https://fixture.invalid/other?next=https://different.invalid/"));
        for other in [
            "https://fixture.invalid.other/",
            "http://fixture.invalid/",
            "https://fixture.invalid:9443/",
            "https://fixture.invalid@other.invalid",
            "https://other.invalid@fixture.invalid/",
            "about:blank",
            "data:text/html,unapproved",
            "https://fixture.invalid\\other/",
        ] {
            assert!(!s.allows(other));
        }
        for other in [
            "https://:99/",
            "https://host:99999/",
            "https://host:%2f",
            "https://[::1]oops",
        ] {
            assert!(Scope::new(other).is_none());
        }
        assert_eq!(
            Scope::new("https://[::1]:8443/a").unwrap().label(),
            "https://[::1]:8443"
        );
    }
    #[test]
    fn only_compiled_demo_is_permitted() {
        let url = demo_address();
        let s = Scope::new(&url).unwrap();
        assert!(s.allows(&url));
        assert_eq!(s.label(), "demo");
        assert!(!s.allows(&(url + "#changed")));
        assert!(Scope::new("data:text/html;charset=utf-8,Hello").is_none());
    }
}
