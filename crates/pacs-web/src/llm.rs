//! OpenAI-compatible文本起草适配器。
//!
//! 该模块只处理医生主动选择的结构化字段，不读取影像，也不接收患者姓名、
//! Patient ID、Study UID 等身份信息。provider 原始响应不写日志，调用摘要由
//! `report_ai_runs` 记录。

use std::env;
use std::time::{Duration, Instant};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Url};
use ring::aead;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const PROMPT_VERSION: &str = "report-narrative-zh-v1";
const DEFAULT_MODEL: &str = "gpt-4o-mini";
const MAX_OUTPUT_CHARS: usize = 20_000;

#[derive(Clone)]
pub struct LlmConfig {
    enabled: bool,
    base_url: Option<Url>,
    api_key: Option<String>,
    model: String,
    timeout: Duration,
}

#[derive(Debug, Clone, Serialize)]
pub struct LlmConnectionProbe {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub message: String,
}

impl LlmConfig {
    pub fn disabled() -> Self {
        Self {
            enabled: false,
            base_url: None,
            api_key: None,
            model: DEFAULT_MODEL.to_owned(),
            timeout: Duration::from_secs(45),
        }
    }

    /// Build the runtime config from the institution row. The API key is
    /// already decrypted by the caller and is never serialized to clients.
    pub fn from_stored(
        enabled: bool,
        provider: &str,
        base_url: Option<&str>,
        model: Option<&str>,
        api_key: Option<String>,
    ) -> Result<Self, LlmError> {
        if provider != "openai_compatible" {
            return Err(LlmError::Configuration);
        }
        let base_url = base_url.and_then(normalize_base_url);
        let model = model.unwrap_or_default().trim().to_owned();
        Ok(Self {
            enabled,
            base_url,
            api_key: api_key.filter(|value| !value.trim().is_empty()),
            model,
            timeout: Duration::from_secs(45),
        })
    }

    pub fn enabled(&self) -> bool {
        self.enabled && self.base_url.is_some() && !self.model.is_empty()
    }

    pub fn provider(&self) -> &'static str {
        "openai_compatible"
    }

    pub fn model(&self) -> &str {
        &self.model
    }

    pub fn input_hashes(payload: &Value) -> Result<(String, String), LlmError> {
        let input = model_input(payload)?;
        let schema = input.get("template").cloned().unwrap_or(Value::Null);
        Ok((sha256_json(&schema)?, sha256_json(&input)?))
    }

    pub async fn generate(&self, payload: &Value) -> Result<GeneratedReport, LlmError> {
        if !self.enabled() {
            return Err(LlmError::NotConfigured);
        }
        let base = self.base_url.as_ref().expect("enabled config has URL");
        let endpoint = base
            .join("chat/completions")
            .map_err(|_| LlmError::Configuration)?;
        let input = model_input(payload)?;
        let system = r#"你是放射科报告文字整理助手，不是诊断者。你只能依据用户提供的结构化字段生成中文报告草稿。
严格要求：
1. 只改写已有事实，不得补充未提供的病变、尺寸、部位、时间、患者信息或阴性结论。
2. 影像所见写成连贯、客观、医学上自然的段落；诊断意见只总结输入中明确的异常或正常选项；建议没有明确输入时返回 null。
3. 保留数值、单位、程度和补充描述，不要把字段名逐项机械重复。
4. 仅返回 JSON 对象，不要 Markdown、解释或代码围栏，键必须为 findings、impression、recommendation。
5. findings 和 impression 必须是非空字符串；recommendation 可以是 null。"#;
        let request = json!({
            "model": self.model,
            "temperature": 0.15,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": serde_json::to_string(&input).map_err(|_| LlmError::InvalidInput)?},
            ],
        });
        let client = Client::builder()
            .timeout(self.timeout)
            .build()
            .map_err(|_| LlmError::Configuration)?;
        let mut request_builder = client.post(endpoint).json(&request);
        if let Some(key) = &self.api_key {
            request_builder = request_builder.bearer_auth(key);
        }
        let response = request_builder
            .send()
            .await
            .map_err(|_| LlmError::Upstream)?;
        if !response.status().is_success() {
            // 不读取或记录完整 provider body，避免把上游内容带入服务日志。
            return Err(LlmError::UpstreamStatus(response.status().as_u16()));
        }
        let body: ChatCompletionResponse = response
            .json()
            .await
            .map_err(|_| LlmError::InvalidResponse)?;
        let content = body
            .choices
            .first()
            .and_then(|choice| choice.message.content.as_deref())
            .ok_or(LlmError::InvalidResponse)?;
        parse_generated_report(content)
    }

    /// 管理员测试连通性：短超时探测 `/models` 或最小化 `chat/completions`，不打印或返回 API Key。
    pub async fn test_connection(&self) -> Result<LlmConnectionProbe, LlmError> {
        let base = self.base_url.as_ref().ok_or(LlmError::Configuration)?;
        if self.model.trim().is_empty() {
            return Err(LlmError::Configuration);
        }
        let client = Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| LlmError::Configuration)?;
        let start = Instant::now();

        let models_endpoint = base.join("models").map_err(|_| LlmError::Configuration)?;
        let mut models_req = client.get(models_endpoint);
        if let Some(key) = &self.api_key {
            models_req = models_req.bearer_auth(key);
        }
        if let Ok(resp) = models_req.send().await {
            let status = resp.status();
            if status.is_success() {
                return Ok(LlmConnectionProbe {
                    ok: true,
                    latency_ms: start.elapsed().as_millis() as u64,
                    model: self.model.clone(),
                    message: "模型列表接口连通正常".to_owned(),
                });
            }
            if !matches!(status.as_u16(), 404 | 405 | 501) {
                return Err(LlmError::UpstreamStatus(status.as_u16()));
            }
        }

        let chat_endpoint = base
            .join("chat/completions")
            .map_err(|_| LlmError::Configuration)?;
        let payload = json!({
            "model": self.model,
            "max_tokens": 1,
            "temperature": 0,
            "messages": [{"role": "user", "content": "ping"}],
        });
        let mut chat_req = client.post(chat_endpoint).json(&payload);
        if let Some(key) = &self.api_key {
            chat_req = chat_req.bearer_auth(key);
        }
        let response = chat_req.send().await.map_err(|_| LlmError::Upstream)?;
        if !response.status().is_success() {
            return Err(LlmError::UpstreamStatus(response.status().as_u16()));
        }
        Ok(LlmConnectionProbe {
            ok: true,
            latency_ms: start.elapsed().as_millis() as u64,
            model: self.model.clone(),
            message: "对话补全接口连通正常".to_owned(),
        })
    }
}

const LLM_KEY_AAD: &[u8] = b"aetheris/institution-llm-api-key/v1";

/// Encrypt an API key with the server JWT secret. The JWT secret is already a
/// mandatory server-side secret; the encrypted value is safe to persist in the
/// institution row and is never returned through the API.
pub fn seal_api_key(api_key: &str) -> Result<(String, String), LlmError> {
    let api_key = api_key.trim();
    if api_key.is_empty() {
        return Err(LlmError::Configuration);
    }
    let key = master_key()?;
    let unbound =
        aead::UnboundKey::new(&aead::AES_256_GCM, &key).map_err(|_| LlmError::Configuration)?;
    let sealing_key = aead::LessSafeKey::new(unbound);
    let mut nonce_bytes = [0_u8; 12];
    SystemRandom::new()
        .fill(&mut nonce_bytes)
        .map_err(|_| LlmError::Configuration)?;
    let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);
    let mut plaintext = api_key.as_bytes().to_vec();
    sealing_key
        .seal_in_place_append_tag(nonce, aead::Aad::from(LLM_KEY_AAD), &mut plaintext)
        .map_err(|_| LlmError::Configuration)?;
    let mut sealed = nonce_bytes.to_vec();
    sealed.extend_from_slice(&plaintext);
    Ok((
        format!("v1.{}", URL_SAFE_NO_PAD.encode(sealed)),
        api_key_hint(api_key),
    ))
}

pub fn open_api_key(ciphertext: &str) -> Result<String, LlmError> {
    let encoded = ciphertext
        .strip_prefix("v1.")
        .ok_or(LlmError::Configuration)?;
    let sealed = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|_| LlmError::Configuration)?;
    if sealed.len() <= 12 {
        return Err(LlmError::Configuration);
    }
    let key = master_key()?;
    let unbound =
        aead::UnboundKey::new(&aead::AES_256_GCM, &key).map_err(|_| LlmError::Configuration)?;
    let opening_key = aead::LessSafeKey::new(unbound);
    let nonce_bytes: [u8; 12] = sealed[..12]
        .try_into()
        .map_err(|_| LlmError::Configuration)?;
    let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);
    let mut plaintext = sealed[12..].to_vec();
    let plaintext = opening_key
        .open_in_place(nonce, aead::Aad::from(LLM_KEY_AAD), &mut plaintext)
        .map_err(|_| LlmError::Configuration)?;
    String::from_utf8(plaintext.to_vec()).map_err(|_| LlmError::Configuration)
}

pub fn api_key_hint(api_key: &str) -> String {
    let suffix: String = api_key
        .chars()
        .rev()
        .take(4)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    format!("末四位 {suffix}")
}

fn master_key() -> Result<[u8; 32], LlmError> {
    let secret = env::var("PACS_JWT_SECRET")
        .ok()
        .filter(|value| value.trim().len() >= 32)
        .ok_or(LlmError::Configuration)?;
    let digest = Sha256::digest(secret.as_bytes());
    let mut key = [0_u8; 32];
    key.copy_from_slice(&digest);
    Ok(key)
}

fn normalize_base_url(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw).ok()?;
    // 报告文本与 API Key 都要走 TLS;明文 http 仅对本机回环网关放行
    // (Ollama/LM Studio 等本地推理默认 http://127.0.0.1)。
    let loopback_host = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && loopback_host) {
        return None;
    }
    url.host_str()?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    // `Url::join` treats a path without a trailing slash as a file (`/v1` +
    // `chat/completions` would become `/chat/completions`). Normalize it once
    // so both `/v1` and `/v1/` configurations work.
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Some(url)
}

pub fn normalize_base_url_for_validation(raw: &str) -> Option<Url> {
    normalize_base_url(raw)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedReport {
    pub findings: String,
    pub impression: String,
    pub recommendation: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum LlmError {
    #[error("LLM 未配置或未启用")]
    NotConfigured,
    #[error("结构化报告输入无效")]
    InvalidInput,
    #[error("LLM 配置无效")]
    Configuration,
    #[error("LLM 服务暂时不可用")]
    Upstream,
    #[error("LLM 服务返回 HTTP {0}")]
    UpstreamStatus(u16),
    #[error("LLM 返回内容无法解析为报告草稿")]
    InvalidResponse,
    #[error("输入文本疑似包含患者身份信息，已拒绝发送")]
    PhiSuspected,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    message: ChatMessage,
}

#[derive(Debug, Deserialize)]
struct ChatMessage {
    content: Option<String>,
}

fn model_input(payload: &Value) -> Result<Value, LlmError> {
    let structure = payload
        .get("structure")
        .and_then(|value| value.as_object())
        .ok_or(LlmError::InvalidInput)?;
    let values = payload
        .get("values")
        .and_then(Value::as_object)
        .ok_or(LlmError::InvalidInput)?;
    let mut sections = Vec::new();
    for section in structure
        .get("sections")
        .and_then(Value::as_array)
        .ok_or(LlmError::InvalidInput)?
    {
        let id = section
            .get("id")
            .and_then(Value::as_str)
            .ok_or(LlmError::InvalidInput)?;
        let title = section.get("title").and_then(Value::as_str).unwrap_or(id);
        let mut fields = Vec::new();
        for field in section
            .get("fields")
            .and_then(Value::as_array)
            .ok_or(LlmError::InvalidInput)?
        {
            let field_id = field
                .get("id")
                .and_then(Value::as_str)
                .ok_or(LlmError::InvalidInput)?;
            let key = format!("{id}.{field_id}");
            let Some(value) = values.get(&key) else {
                continue;
            };
            let text = render_value(field, value);
            if text.is_empty() {
                continue;
            }
            // 出网前的高置信 PHI 兜底:结构化投影已排除患者字段,但医生在自由
            // 文本框里仍可能手写身份证号/手机号/邮箱。宁可拒绝起草也不外泄。
            if let Some(kind) = suspected_phi_kind(&text) {
                tracing::warn!(field = %key, kind, "自由文本疑似包含患者身份信息,已拒绝发送给 LLM");
                return Err(LlmError::PhiSuspected);
            }
            fields.push(json!({
                "label": field.get("label").and_then(Value::as_str).unwrap_or(field_id),
                "value": text,
            }));
        }
        if !fields.is_empty() {
            sections.push(json!({"id": id, "title": title, "fields": fields}));
        }
    }
    Ok(json!({
        "template": {
            "schema_version": structure.get("schema_version").cloned().unwrap_or(json!(1)),
            "sections": structure.get("sections").cloned().unwrap_or(Value::Array(Vec::new())),
        },
        "selected_findings": sections.iter().filter(|section| section.get("id") == Some(&json!("findings"))).cloned().collect::<Vec<_>>(),
        "selected_impression": sections.iter().filter(|section| section.get("id") == Some(&json!("impression"))).cloned().collect::<Vec<_>>(),
        "selected_recommendation": sections.iter().filter(|section| section.get("id") == Some(&json!("recommendation"))).cloned().collect::<Vec<_>>(),
    }))
}

/// 自由文本里的高置信 PHI 检测。只做误报率可忽略的模式:居民身份证号(18 位)、
/// 手机号(1[3-9] 开头 11 位)、邮箱地址。中文姓名没有可靠特征,强行匹配会
/// 把正常影像描述拦下来 —— 姓名级防护由结构化投影(根本不传患者字段)承担。
fn suspected_phi_kind(text: &str) -> Option<&'static str> {
    // 身份证:6 位地区码 + 8 位出生日期 + 3 位顺序码 + 校验位(数字或 X)
    let mut id_candidates = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| part.len() == 18);
    if id_candidates.any(is_plausible_resident_id) {
        return Some("resident_id");
    }
    // 手机号:前后都不是数字的 1[3-9]xxxxxxxx
    let mut phone_candidates = text
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| (11..=13).contains(&p.len()));
    if phone_candidates.any(|p| {
        p.len() == 11
            && p.starts_with('1')
            && p.as_bytes()[1].is_ascii_digit()
            && (b'3'..=b'9').contains(&p.as_bytes()[1])
    }) {
        return Some("phone");
    }
    if text.contains('@')
        && text
            .split_whitespace()
            .any(|word| word.contains('@') && word.contains('.'))
    {
        return Some("email");
    }
    None
}

/// 粗校验 18 位身份证:出生日期段必须是合法年月日,校验位按 GB 11643 计算。
fn is_plausible_resident_id(part: &str) -> bool {
    let bytes = part.as_bytes();
    if bytes.len() != 18 || !bytes[..17].iter().all(u8::is_ascii_digit) {
        return false;
    }
    let digits: Vec<u8> = bytes[..17].iter().map(|b| b - b'0').collect();
    let year: i32 = digits[6..10]
        .iter()
        .fold(0, |acc, d| acc * 10 + i32::from(*d));
    let month = digits[10] * 10 + digits[11];
    let day = digits[12] * 10 + digits[13];
    if !(1900..=2100).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    const WEIGHTS: [u8; 17] = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    const CHECK: &[u8; 11] = b"10X98765432";
    let sum: u32 = digits
        .iter()
        .zip(WEIGHTS)
        .map(|(d, w)| u32::from(*d) * u32::from(w))
        .sum();
    CHECK[(sum % 11) as usize] == bytes[17].to_ascii_uppercase()
}

fn render_value(field: &Value, value: &Value) -> String {
    match field.get("kind").and_then(Value::as_str) {
        Some("text") => value.as_str().unwrap_or("").trim().to_owned(),
        Some("number") => value.get("value").map(Value::to_string).unwrap_or_default(),
        Some("choice") => {
            let choice = value.get("choice").and_then(Value::as_str).unwrap_or("");
            let label = field
                .get("options")
                .and_then(Value::as_array)
                .and_then(|options| {
                    options
                        .iter()
                        .find(|option| option.get("id").and_then(Value::as_str) == Some(choice))
                })
                .and_then(|option| option.get("label").and_then(Value::as_str))
                .unwrap_or(choice);
            let description = value
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if description.is_empty() {
                label.to_owned()
            } else {
                format!("{label}（{description}）")
            }
        }
        _ => String::new(),
    }
}

fn parse_generated_report(content: &str) -> Result<GeneratedReport, LlmError> {
    let trimmed = content.trim();
    let json_text = trimmed
        .strip_prefix("```")
        .and_then(|value| value.strip_suffix("```"))
        .map(|value| value.trim_start_matches("json").trim())
        .unwrap_or(trimmed);
    let object: Value = serde_json::from_str(json_text).map_err(|_| LlmError::InvalidResponse)?;
    let findings = bounded_text(object.get("findings")).ok_or(LlmError::InvalidResponse)?;
    let impression = bounded_text(object.get("impression")).ok_or(LlmError::InvalidResponse)?;
    let recommendation = match object.get("recommendation") {
        Some(Value::Null) | None => None,
        Some(value) => Some(bounded_text(Some(value)).ok_or(LlmError::InvalidResponse)?),
    };
    Ok(GeneratedReport {
        findings,
        impression,
        recommendation,
    })
}

fn bounded_text(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    if text.is_empty() || text.chars().count() > MAX_OUTPUT_CHARS {
        None
    } else {
        Some(text.to_owned())
    }
}

fn sha256_json(value: &Value) -> Result<String, LlmError> {
    let bytes = serde_json::to_vec(value).map_err(|_| LlmError::InvalidInput)?;
    let mut digest = Sha256::new();
    digest.update(bytes);
    Ok(format!("{:x}", digest.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::State;
    use axum::routing::post;
    use axum::{Json, Router};
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    #[test]
    fn model_input_excludes_direct_identifiers_and_renders_choices() {
        let payload = json!({
            "template_id": "00000000-0000-0000-0000-000000000001",
            "template_version": 2,
            "structure": {"schema_version": 1, "sections": [{
                "id": "findings", "title": "影像所见", "fields": [
                    {"id":"f1","kind":"choice","label":"肺实质","options":[{"id":"n","label":"未见异常"}]}
                ]
            }]},
            "values": {"findings.f1": {"choice":"n"}}
        });
        let input = model_input(&payload).unwrap();
        let text = input.to_string();
        assert!(text.contains("未见异常"));
        assert!(!text.contains("template_id"));
        assert!(!text.contains("Patient"));
    }

    #[test]
    fn parse_accepts_json_code_fence_and_rejects_empty_sections() {
        let output = parse_generated_report("```json\n{\"findings\":\"肺野清晰。\",\"impression\":\"未见活动性病变。\",\"recommendation\":null}\n```").unwrap();
        assert_eq!(output.impression, "未见活动性病变。");
        assert!(parse_generated_report("{\"findings\":\"\",\"impression\":\"x\"}").is_err());
        assert!(
            parse_generated_report(
                "{\"findings\":\"x\",\"impression\":\"y\",\"recommendation\":42}"
            )
            .is_err()
        );
    }

    #[test]
    fn normalizes_provider_base_path_before_joining_endpoint() {
        let url = normalize_base_url("http://127.0.0.1:9000/v1").expect("valid base URL");
        assert_eq!(url.as_str(), "http://127.0.0.1:9000/v1/");
        assert!(normalize_base_url("https://user:password@example.test/v1").is_none());
        assert!(normalize_base_url("https://example.test/v1?token=secret").is_none());
    }

    #[tokio::test]
    async fn generate_calls_openai_compatible_provider_with_projected_fields() {
        async fn completion(
            State(seen): State<Arc<Mutex<Option<Value>>>>,
            Json(body): Json<Value>,
        ) -> Json<Value> {
            *seen.lock().expect("fake provider lock") = Some(body);
            Json(json!({
                "choices": [{"message": {"content": "{\"findings\":\"双肺清晰。\",\"impression\":\"未见异常。\",\"recommendation\":null}"}}]
            }))
        }

        let seen = Arc::new(Mutex::new(None));
        let app = Router::new()
            .route("/v1/chat/completions", post(completion))
            .with_state(Arc::clone(&seen));
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("fake provider bind");
        let address = listener.local_addr().expect("fake provider address");
        tokio::spawn(async move {
            axum::serve(listener, app)
                .await
                .expect("fake provider serve");
        });

        let config = LlmConfig {
            enabled: true,
            base_url: Some(Url::parse(&format!("http://{address}/v1/")).unwrap()),
            api_key: None,
            model: "fake-model".to_owned(),
            timeout: Duration::from_secs(5),
        };
        let payload = json!({
            "template_id": "00000000-0000-0000-0000-000000000001",
            "structure": {"schema_version": 1, "sections": [{
                "id": "findings", "title": "影像所见", "fields": [{
                    "id": "f1", "kind": "choice", "label": "肺实质",
                    "options": [{"id": "normal", "label": "未见异常"}]
                }]
            }]},
            "values": {"findings.f1": {"choice": "normal"}},
            "patient_name": "不应发送",
            "study_uid": "1.2.3"
        });

        let output = config
            .generate(&payload)
            .await
            .expect("fake provider response");
        assert_eq!(output.impression, "未见异常。");
        let sent = seen
            .lock()
            .expect("fake provider lock")
            .clone()
            .expect("request captured");
        let serialized = sent.to_string();
        assert!(serialized.contains("未见异常"));
        assert!(!serialized.contains("不应发送"));
        assert!(!serialized.contains("1.2.3"));
    }

    /// v1.1 T-106:明文 http 仅放行本机回环网关,远程 provider 必须 HTTPS。
    #[test]
    fn plaintext_http_is_rejected_for_remote_providers() {
        assert!(
            normalize_base_url("http://127.0.0.1:9000/v1").is_some(),
            "本机回环网关应放行"
        );
        assert!(
            normalize_base_url("http://localhost:11434/v1").is_some(),
            "localhost 网关应放行"
        );
        assert!(
            normalize_base_url("http://api.deepseek.com/v1").is_none(),
            "远程明文必须拒绝"
        );
        assert!(
            normalize_base_url("https://api.deepseek.com/v1").is_some(),
            "HTTPS 应放行"
        );
    }

    /// v1.1 T-106:自由文本里的身份证/手机号/邮箱在出网前被拦下。
    #[test]
    fn phi_patterns_are_detected_in_free_text() {
        assert_eq!(
            suspected_phi_kind("身份证 11010519491231002X"),
            Some("resident_id")
        );
        assert_eq!(suspected_phi_kind("联系 13800138000 复查"), Some("phone"));
        assert_eq!(
            suspected_phi_kind("邮箱 zhang.san@example.com"),
            Some("email")
        );
        // 正常影像描述不得误伤
        assert_eq!(
            suspected_phi_kind("双肺纹理增粗,可见 12 mm 结节,边界清。"),
            None
        );
        assert_eq!(suspected_phi_kind("随访 3-6 个月复查 CT。"), None);
        // 18 位但校验位/生日不合法的数字串不算身份证
        assert_eq!(suspected_phi_kind("000000000000000000"), None);
    }
}
