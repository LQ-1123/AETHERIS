//! 进程存活与服务就绪探针,以及运维指标出口。
//!
//! `/healthz` 只回答「进程还活着」;`/readyz` 回答「能不能接流量」——
//! 数据库、存储目录之外,v1.1 起还检查后台 worker 心跳:一个卡死的
//! worker 会让作业悄悄堆积,这种状态下不该再报告就绪。
//! `/metrics` 输出 Prometheus 文本格式的 worker 心跳与作业队列深度。

use axum::extract::State;
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use tokio::fs;

use crate::routes::WebState;

pub fn routes(state: WebState) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/metrics", get(metrics))
        .with_state(state)
}

async fn healthz() -> impl IntoResponse {
    (StatusCode::OK, Json(serde_json::json!({ "status": "ok" })))
}

async fn readyz(State(state): State<WebState>) -> impl IntoResponse {
    let database_ok = sqlx::query("SELECT 1").execute(&state.pool).await.is_ok();
    let storage_ok = match state.store.as_ref() {
        Some(store) => fs::metadata(store.root())
            .await
            .map(|metadata| metadata.is_dir())
            .unwrap_or(false),
        None => false,
    };
    let workers = state.metrics.snapshot();
    let workers_ok = state.metrics.all_alive();
    let ready = database_ok && storage_ok && workers_ok;
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        status,
        Json(serde_json::json!({
            "status": if ready { "ready" } else { "not_ready" },
            "database": database_ok,
            "storage": storage_ok,
            "workers": workers.iter().map(|worker| serde_json::json!({
                "kind": worker.kind,
                "heartbeat_age_seconds": worker.age_secs,
                "busy": worker.busy,
                "alive": worker.alive,
            })).collect::<Vec<_>>(),
        })),
    )
}

/// Prometheus 文本格式。worker 心跳来自进程内注册表;作业队列深度来自
/// 数据库实查(堆积是就绪之外最重要的容量信号)。
async fn metrics(State(state): State<WebState>) -> impl IntoResponse {
    let mut body = crate::metrics::render_workers_prometheus(&state.metrics.snapshot());

    type JobRow = (String, String, i64, Option<chrono::DateTime<chrono::Utc>>);
    let jobs: Result<Vec<JobRow>, _> = sqlx::query_as(
        r#"SELECT kind, status::text, count(*)::bigint,
                      min(CASE WHEN status='queued' THEN created_at END)
               FROM background_jobs GROUP BY kind, status"#,
    )
    .fetch_all(&state.pool)
    .await;
    match jobs {
        Ok(rows) => {
            body.push_str(
                "# HELP aetheris_job_depth Number of background jobs by kind and status.\n",
            );
            body.push_str("# TYPE aetheris_job_depth gauge\n");
            let now = chrono::Utc::now();
            let mut oldest: std::collections::HashMap<String, i64> =
                std::collections::HashMap::new();
            for (kind, status, count, oldest_queued) in &rows {
                body.push_str(&format!(
                    "aetheris_job_depth{{kind=\"{kind}\",status=\"{status}\"}} {count}\n"
                ));
                if let Some(queued_at) = oldest_queued {
                    let age = (now - queued_at).num_seconds().max(0);
                    oldest
                        .entry(kind.clone())
                        .and_modify(|value| *value = (*value).min(age))
                        .or_insert(age);
                }
            }
            body.push_str("# HELP aetheris_job_oldest_queued_age_seconds Age of the oldest queued job per kind.\n");
            body.push_str("# TYPE aetheris_job_oldest_queued_age_seconds gauge\n");
            let mut kinds: Vec<&String> = oldest.keys().collect();
            kinds.sort();
            for kind in kinds {
                body.push_str(&format!(
                    "aetheris_job_oldest_queued_age_seconds{{kind=\"{kind}\"}} {}\n",
                    oldest[kind]
                ));
            }
        }
        Err(error) => {
            // 指标出口不因查询失败而 5xx:Prometheus 抓取侧会把缺行列当作异常,
            // 但就绪与否的权威判断在 /readyz。
            tracing::warn!(%error, "作业队列指标查询失败");
        }
    }

    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        body,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use sqlx::postgres::PgPoolOptions;
    use tower::ServiceExt;

    #[tokio::test]
    async fn healthz_is_live_without_database() {
        let pool = PgPoolOptions::new()
            .connect_lazy("postgres://localhost/health_probe")
            .expect("应能构造惰性连接池");
        let response = routes(WebState::new(pool))
            .oneshot(Request::get("/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    /// v1.1 T-102:刚打过心跳的 worker 不影响就绪;/metrics 能被消费。
    /// 数据库不可达在这里仍会判 not_ready,所以本测试只断言 workers 字段
    /// 与 /metrics 输出,不断言整体 200。
    #[tokio::test]
    async fn metrics_reports_worker_heartbeats() {
        let pool = PgPoolOptions::new()
            .connect_lazy("postgres://localhost/health_probe")
            .expect("应能构造惰性连接池");
        let state = WebState::new(pool);
        state.metrics.beat("transform", false);

        let response = routes(state.clone())
            .oneshot(Request::get("/metrics").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        let text = String::from_utf8_lossy(&body);
        assert!(
            text.contains("aetheris_worker_heartbeat_age_seconds{worker=\"transform\"}"),
            "metrics 应包含 worker 心跳行:\n{text}"
        );

        let ready = routes(state)
            .oneshot(Request::get("/readyz").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let body = axum::body::to_bytes(ready.into_body(), usize::MAX)
            .await
            .unwrap();
        let text = String::from_utf8_lossy(&body);
        assert!(
            text.contains("\"kind\":\"transform\"") && text.contains("\"alive\":true"),
            "readyz 应报告存活 worker:\n{text}"
        );
    }
}
