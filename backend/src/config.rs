//! Configuration from environment variables.
//!
//! | Variable             | Default               | Meaning                                      |
//! |----------------------|-----------------------|----------------------------------------------|
//! | `FLUIN_ADDR`         | `127.0.0.1:3000`      | address to listen on (`0.0.0.0:3000` in prod) |
//! | `FLUIN_DATABASE_URL` | `sqlite://fluin.db`   | SQLite file (created if missing)             |
//! | `FLUIN_API_TOKEN`    | unset                 | if set, required as `Bearer` token on the API |
//! | `FLUIN_STATIC_DIR`   | unset                 | serve the built web app (e.g. `../web/dist`) |
//! | `FLUIN_MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | extra hostnames `/mcp` accepts (your domain in prod) |

use std::net::SocketAddr;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct Config {
    pub addr: SocketAddr,
    pub database_url: String,
    pub api_token: Option<String>,
    pub static_dir: Option<PathBuf>,
    pub mcp_allowed_hosts: Vec<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let var = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());

        let addr = var("FLUIN_ADDR")
            .unwrap_or_else(|| "127.0.0.1:3000".into())
            .parse()
            .map_err(|e| format!("FLUIN_ADDR is not a valid socket address: {e}"))?;

        Ok(Self {
            addr,
            database_url: var("FLUIN_DATABASE_URL").unwrap_or_else(|| "sqlite://fluin.db".into()),
            api_token: var("FLUIN_API_TOKEN"),
            static_dir: var("FLUIN_STATIC_DIR").map(PathBuf::from),
            mcp_allowed_hosts: parse_mcp_hosts(var("FLUIN_MCP_ALLOWED_HOSTS")),
        })
    }
}

/// `FLUIN_MCP_ALLOWED_HOSTS` adds hostnames to the loopback defaults (so an agent on the server
/// itself keeps working).
pub fn parse_mcp_hosts(value: Option<String>) -> Vec<String> {
    let mut hosts = default_mcp_hosts();
    for h in value.iter().flat_map(|v| v.split(',')).map(str::trim) {
        if !h.is_empty() && !hosts.iter().any(|x| x == h) {
            hosts.push(h.to_string());
        }
    }
    hosts
}

/// Loopback only: `/mcp` rejects other `Host` headers (DNS-rebinding protection) unless
/// `FLUIN_MCP_ALLOWED_HOSTS` lists the public hostname(s).
pub fn default_mcp_hosts() -> Vec<String> {
    ["localhost", "127.0.0.1", "::1"]
        .into_iter()
        .map(String::from)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_mcp_hosts_keep_loopback() {
        let hosts = parse_mcp_hosts(Some("fluin.example.com, other.example.com".into()));
        for h in [
            "fluin.example.com",
            "other.example.com",
            "localhost",
            "127.0.0.1",
            "::1",
        ] {
            assert!(hosts.iter().any(|x| x == h), "{h} missing from {hosts:?}");
        }
        assert_eq!(parse_mcp_hosts(None), default_mcp_hosts());
    }
}
