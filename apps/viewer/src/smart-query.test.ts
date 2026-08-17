import { describe, expect, it } from 'vitest';
import { STATUS_ALIASES, parseSmartQuery } from './smart-query';

/**
 * 智能搜索框 v2 解析器单测。
 * 判定优先级（逐词，从高到低）：模态 → 状态 → 部位 → 姓名。
 */

const MODALITIES = ['CT', 'MR', 'DR', 'CR', 'US', 'MG', 'PET', 'RT'];
const BODY_PARTS = ['胸部', '头部', '腹部', '脊柱', 'CHEST'];

function parse(input: string) {
  return parseSmartQuery(input, { modalities: MODALITIES, bodyParts: BODY_PARTS });
}

describe('parseSmartQuery 姓名兜底', () => {
  it('纯姓名 → query=姓名', () => {
    const result = parse('张三');
    expect(result).toEqual({
      query: '张三',
      modality: null,
      reportStatus: null,
      bodyPart: null,
    });
  });

  it('未知词兜底姓名（多词 AND join）', () => {
    const result = parse('李四 王五');
    expect(result.query).toBe('李四 王五');
    expect(result.modality).toBeNull();
    expect(result.reportStatus).toBeNull();
    expect(result.bodyPart).toBeNull();
  });

  it('空输入 → 全空', () => {
    expect(parse('')).toEqual({ query: '', modality: null, reportStatus: null, bodyPart: null });
  });

  it('多空格/首尾空格容错', () => {
    expect(parse('  张三  李四  ').query).toBe('张三 李四');
  });
});

describe('parseSmartQuery 组合解析', () => {
  it('「胸部 CT 未书写」→ 部位+模态+状态', () => {
    const result = parse('胸部 CT 未书写');
    expect(result).toEqual({
      query: '',
      modality: 'CT',
      reportStatus: 'pending',
      bodyPart: '胸部',
    });
  });

  it('「张 胸部 CT 未书写」→ 姓名+部位+模态+状态全命中', () => {
    const result = parse('张 胸部 CT 未书写');
    expect(result.query).toBe('张');
    expect(result.modality).toBe('CT');
    expect(result.reportStatus).toBe('pending');
    expect(result.bodyPart).toBe('胸部');
  });

  it('优先级：模态先于部位（CT 不作部位处理）', () => {
    const result = parse('CT');
    expect(result.modality).toBe('CT');
    expect(result.bodyPart).toBeNull();
  });
});

describe('parseSmartQuery 模态', () => {
  it('大小写不敏感：ct/CT/Ct 均命中并规范为大写', () => {
    expect(parse('ct').modality).toBe('CT');
    expect(parse('CT').modality).toBe('CT');
    expect(parse('Ct').modality).toBe('CT');
  });

  it('未知模态词不命中（落入姓名）', () => {
    const result = parse('XX');
    expect(result.modality).toBeNull();
    expect(result.query).toBe('XX');
  });
});

describe('parseSmartQuery 状态别名', () => {
  it('状态别名全覆盖', () => {
    expect(STATUS_ALIASES).toEqual({
      未书写: 'pending',
      待书写: 'pending',
      待审核: 'submitted',
      审核中: 'submitted',
      已签发: 'signed',
      已签: 'signed',
      阳性: 'positive',
      异常: 'positive',
    });
    expect(parse('未书写').reportStatus).toBe('pending');
    expect(parse('待书写').reportStatus).toBe('pending');
    expect(parse('待审核').reportStatus).toBe('submitted');
    expect(parse('审核中').reportStatus).toBe('submitted');
    expect(parse('已签发').reportStatus).toBe('signed');
    expect(parse('已签').reportStatus).toBe('signed');
    expect(parse('阳性').reportStatus).toBe('positive');
    expect(parse('异常').reportStatus).toBe('positive');
  });

  it('状态词不落入姓名', () => {
    const result = parse('已签发');
    expect(result.query).toBe('');
    expect(result.reportStatus).toBe('signed');
  });
});

describe('parseSmartQuery 部位包含匹配', () => {
  it('候选含「胸部」时输入「胸」或「胸部」都命中', () => {
    expect(parse('胸').bodyPart).toBe('胸');
    expect(parse('胸部').bodyPart).toBe('胸部');
  });

  it('大小写不敏感：CHEST/chest/Chest 均命中', () => {
    expect(parse('CHEST').bodyPart).toBe('CHEST');
    expect(parse('chest').bodyPart).toBe('chest');
    expect(parse('Chest').bodyPart).toBe('Chest');
  });

  it('部位匹配到第一个候选即定', () => {
    // 候选 BODY_PARTS 中第一个包含「部」的是「胸部」。
    expect(parse('部').bodyPart).toBe('部');
  });
});
