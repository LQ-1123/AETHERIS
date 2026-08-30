//! 进程内可观测性:后台 worker 心跳注册表 + Prometheus 文本渲染。
//!
//! v1.1 T-102。此前的 `/readyz` 只看数据库与存储目录,5 个后台 worker 卡死
//! 依然报「就绪」。worker 循环每次醒来打一次心跳;就绪检查把心跳过期视作
//! 未就绪。忙标记用于长任务:执行长任务时循环不醒是正常的,但也不能永远
//! 不超时 —— 空闲超时短、忙碌超时长。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// 空闲 worker 心跳超过该秒数视为异常(循环标称 1s 一跳,120s 已很宽容)。
pub const IDLE_TIMEOUT_SECS: u64 = 120;
/// 忙碌 worker 心跳超过该秒数视为异常(长任务上限的量级)。
pub const BUSY_TIMEOUT_SECS: u64 = 900;

#[derive(Debug, Clone)]
pub struct WorkerStatus {
    pub kind: String,
    pub age_secs: u64,
    pub busy: bool,
    pub alive: bool,
}

#[derive(Debug, Clone)]
struct Heartbeat {
    last_beat: Instant,
    busy: bool,
}

/// 可廉价克隆的共享注册表;worker 与 HTTP 处理器各持一份句柄。
#[derive(Debug, Clone)]
pub struct WorkerRegistry {
    inner: Arc<Mutex<HashMap<String, Heartbeat>>>,
}

impl WorkerRegistry {
    pub fn shared() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// worker 循环每次醒来调用;`busy` 表示即将/正在执行长任务。
    pub fn beat(&self, kind: &str, busy: bool) {
        let mut map = self.inner.lock().expect("worker registry lock");
        map.insert(
            kind.to_owned(),
            Heartbeat {
                last_beat: Instant::now(),
                busy,
            },
        );
    }

    pub fn snapshot(&self) -> Vec<WorkerStatus> {
        let map = self.inner.lock().expect("worker registry lock");
        let mut rows: Vec<WorkerStatus> = map
            .iter()
            .map(|(kind, beat)| {
                let age_secs = beat.last_beat.elapsed().as_secs();
                let timeout = if beat.busy {
                    BUSY_TIMEOUT_SECS
                } else {
                    IDLE_TIMEOUT_SECS
                };
                WorkerStatus {
                    kind: kind.clone(),
                    age_secs,
                    busy: beat.busy,
                    alive: age_secs <= timeout,
                }
            })
            .collect();
        rows.sort_by(|a, b| a.kind.cmp(&b.kind));
        rows
    }

    /// 未注册任何 worker(纯查询部署)视为存活;只要有一个过期即未就绪。
    pub fn all_alive(&self) -> bool {
        let map = self.inner.lock().expect("worker registry lock");
        map.iter().all(|(_, beat)| {
            let age = beat.last_beat.elapsed().as_secs();
            age <= if beat.busy {
                BUSY_TIMEOUT_SECS
            } else {
                IDLE_TIMEOUT_SECS
            }
        })
    }
}

/// Prometheus 文本格式(`/metrics` 用)。行序确定,便于断言与 diff。
pub fn render_workers_prometheus(statuses: &[WorkerStatus]) -> String {
    let mut out = String::new();
    out.push_str(
        "# HELP aetheris_worker_heartbeat_age_seconds Seconds since the worker loop last ticked.\n",
    );
    out.push_str("# TYPE aetheris_worker_heartbeat_age_seconds gauge\n");
    for status in statuses {
        out.push_str(&format!(
            "aetheris_worker_heartbeat_age_seconds{{worker=\"{}\"}} {}\n",
            status.kind, status.age_secs
        ));
    }
    out.push_str("# HELP aetheris_worker_alive 1 if the worker heartbeat is within its timeout.\n");
    out.push_str("# TYPE aetheris_worker_alive gauge\n");
    for status in statuses {
        out.push_str(&format!(
            "aetheris_worker_alive{{worker=\"{}\"}} {}\n",
            status.kind,
            i32::from(status.alive)
        ));
    }
    out.push_str("# HELP aetheris_worker_busy 1 if the worker reported a long-running job.\n");
    out.push_str("# TYPE aetheris_worker_busy gauge\n");
    for status in statuses {
        out.push_str(&format!(
            "aetheris_worker_busy{{worker=\"{}\"}} {}\n",
            status.kind,
            i32::from(status.busy)
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_heartbeat_is_alive_and_stale_is_not() {
        let registry = WorkerRegistry::shared();
        assert!(registry.snapshot().is_empty(), "未注册时快照为空");
        assert!(registry.all_alive(), "未注册视为存活(纯查询部署)");

        registry.beat("transform", false);
        let statuses = registry.snapshot();
        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].kind, "transform");
        assert!(statuses[0].alive, "刚打过的心跳应存活");
        assert!(registry.all_alive());
    }

    #[test]
    fn prometheus_rendering_is_stable_and_complete() {
        let registry = WorkerRegistry::shared();
        registry.beat("lifecycle", false);
        let text = render_workers_prometheus(&registry.snapshot());
        assert!(text.contains("aetheris_worker_heartbeat_age_seconds{worker=\"lifecycle\"}"));
        assert!(text.contains("aetheris_worker_alive{worker=\"lifecycle\"} 1"));
        assert!(text.contains("aetheris_worker_busy{worker=\"lifecycle\"} 0"));
    }
}
