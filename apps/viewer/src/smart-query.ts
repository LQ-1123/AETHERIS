/**
 * 智能搜索框 v2 解析器（纯函数，无 DOM 依赖，可单测）。
 *
 * 判定优先级（逐词，从高到低）：模态 → 状态 → 部位 → 姓名。
 * - 模态：词大写后 ∈ 模态候选集（来自 filter-options 的 modalities，动态词表）。
 * - 状态：词 ∈ STATUS_ALIASES（封闭小集合，业务语义固定）。
 * - 部位：词与 body_parts 候选做包含匹配（候选包含词，大小写不敏感；动态词表
 *   来自后端 DISTINCT body_part_examined，无硬编码词典）。
 * - 姓名：未命中前三类的词 join(' ') 作为 query（后端对姓名/PatientID 模糊匹配）。
 *   每个类别只取第一个命中的词（匹配到第一个即定）。
 */

export interface SmartQueryOptions {
  modalities: string[];
  bodyParts: string[];
}

export interface SmartQuery {
  /** 未命中模态/状态/部位的名词（多个 AND），可空串。 */
  query: string;
  /** 命中的模态（规范为大写），无则 null。 */
  modality: string | null;
  /** 命中的报告状态（pending/submitted/signed/positive），无则 null。 */
  reportStatus: '' | 'pending' | 'submitted' | 'signed' | 'positive' | null;
  /** 命中的部位词（原词透传，后端 ILIKE %词% 过滤），无则 null。 */
  bodyPart: string | null;
}

/** 状态别名 → 后端 report_status 取值。封闭小集合，业务语义固定。 */
export const STATUS_ALIASES: Record<string, string> = {
  未书写: 'pending',
  待书写: 'pending',
  待审核: 'submitted',
  审核中: 'submitted',
  已签发: 'signed',
  已签: 'signed',
  阳性: 'positive',
  异常: 'positive',
};

/** 报告状态 → 中文标签（chips 展示用）。 */
export const STATUS_LABELS: Record<string, string> = {
  pending: '待书写',
  submitted: '待审核',
  signed: '已签发',
  positive: '阳性',
};

export function parseSmartQuery(input: string, options: SmartQueryOptions): SmartQuery {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  let modality: string | null = null;
  let reportStatus: SmartQuery['reportStatus'] = null;
  let bodyPart: string | null = null;
  const nameTokens: string[] = [];

  for (const token of tokens) {
    if (modality === null) {
      const upper = token.toUpperCase();
      if (options.modalities.includes(upper)) {
        modality = upper;
        continue;
      }
    }
    if (reportStatus === null) {
      const status = STATUS_ALIASES[token];
      if (status) {
        reportStatus = status as SmartQuery['reportStatus'];
        continue;
      }
    }
    if (bodyPart === null) {
      const lower = token.toLowerCase();
      const matched = options.bodyParts.some((bp) => bp.toLowerCase().includes(lower));
      if (matched) {
        bodyPart = token;
        continue;
      }
    }
    nameTokens.push(token);
  }

  return { query: nameTokens.join(' '), modality, reportStatus, bodyPart };
}
