/**
 * AETHERIS 软件工程课程设计报告生成脚本
 * 规范：学术场景（docx skill scenes/academic.md）——三线表、章标题编号、分节页码、TOC 字段
 */
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  ImageRun, PageBreak, Header, Footer, PageNumber, NumberFormat,
  AlignmentType, HeadingLevel, WidthType, BorderStyle, ShadingType,
  SectionType, TableOfContents, VerticalAlign,
} = require("docx");
const fs = require("fs");
const path = require("path");

const ROOT = "/Users/sunyulin/Documents/vscode/remote_pacs";
const FIG = path.join(ROOT, "course-design/figures");
const DEMO = path.join(ROOT, "demo-workflows");
const REAL = path.join(ROOT, "course-design/figures/real");

/* 字体模式：默认 SimSun/SimHei（Windows/WPS 规范）；PRINT_FONTS=mac 时改用
 * 本机存在的 CJK 字体（Songti SC / Hiragino Sans GB），仅供 LibreOffice 转 PDF，
 * 避免 macOS 缺少 SimSun/SimHei 导致 PDF 中文变方框。 */
const PRINT_MAC = process.env.PRINT_FONTS === "mac";
const EA_BODY = PRINT_MAC ? "Songti SC" : "SimSun";
const EA_HEAD = PRINT_MAC ? "Hiragino Sans GB" : "SimHei";
const OUT_NAME = PRINT_MAC ? "AETHERIS课程设计报告-print.docx" : "AETHERIS课程设计报告.docx";

/* ---------- 基础工具 ---------- */
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };

function pngSize(buf) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    alignment: AlignmentType.CENTER,
    spacing: { before: 480, after: 360, line: 360 },
    children: [new TextRun({ text, bold: true, size: 32, color: "000000", font: { eastAsia: EA_HEAD, ascii: "Times New Roman" } })],
  });
}
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 360, after: 240, line: 360 },
    children: [new TextRun({ text, bold: true, size: 30, color: "000000", font: { eastAsia: EA_HEAD, ascii: "Times New Roman" } })],
  });
}
function h3(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3,
    spacing: { before: 240, after: 120, line: 360 },
    children: [new TextRun({ text, bold: true, size: 28, color: "000000", font: { eastAsia: EA_HEAD, ascii: "Times New Roman" } })],
  });
}
function body(text, opts) {
  const runs = Array.isArray(text) ? text : [new TextRun({ text, size: 24, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })];
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    indent: { firstLine: 480 },
    spacing: { line: 360 },
    ...opts,
    children: runs,
  });
}
function run(text, extra) { return new TextRun({ text, size: 24, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" }, ...extra }); }
function citeMark(n) { return new TextRun({ text: `[${n}]`, superScript: true, size: 18, color: "000000", font: { ascii: "Times New Roman", eastAsia: EA_BODY } }); }

/* 图：题注在下，居中，五号宋体 */
function figure(file, caption, targetWidth) {
  const buf = fs.readFileSync(file);
  const { width, height } = pngSize(buf);
  let w = targetWidth || 560;
  let h = Math.round(w * height / width);
  if (h > 620) { h = 620; w = Math.round(h * width / height); }
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      spacing: { before: 120 },
      children: [new ImageRun({ data: buf, transformation: { width: w, height: h }, type: "png" })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 60, after: 200 },
      children: [new TextRun({ text: caption, size: 21, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
    }),
  ];
}

/* 三线表：题注在上（keepNext） */
function threeLine(caption, headers, rows, colWidths, fontSize) {
  const fz = fontSize || 20;
  const capPara = new Paragraph({
    alignment: AlignmentType.CENTER,
    keepNext: true,
    spacing: { before: 200, after: 80 },
    children: [new TextRun({ text: caption, size: 21, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
  });
  const headerRow = new TableRow({
    tableHeader: true, cantSplit: true,
    children: headers.map((text, i) => new TableCell({
      width: colWidths ? { size: colWidths[i], type: WidthType.PERCENTAGE } : undefined,
      borders: { top: NB, left: NB, right: NB, bottom: { style: BorderStyle.SINGLE, size: 2, color: "000000" } },
      margins: { top: 40, bottom: 40, left: 100, right: 100 },
      verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { line: 360 },
        children: [new TextRun({ text, bold: true, size: fz, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
      })],
    })),
  });
  const dataRows = rows.map(cells => new TableRow({
    cantSplit: true,
    children: cells.map((text, i) => new TableCell({
      width: colWidths ? { size: colWidths[i], type: WidthType.PERCENTAGE } : undefined,
      borders: { top: NB, left: NB, right: NB, bottom: NB },
      margins: { top: 40, bottom: 40, left: 100, right: 100 },
      verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({
        alignment: i === 0 ? AlignmentType.CENTER : AlignmentType.LEFT,
        spacing: { line: 360 },
        children: [new TextRun({ text, size: fz, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
      })],
    })),
  }));
  const table = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: "000000" },
      left: NB, right: NB, insideHorizontal: NB, insideVertical: NB,
    },
    rows: [headerRow, ...dataRows],
  });
  return [capPara, table, new Paragraph({ spacing: { after: 120 }, children: [] })];
}

/* 代码/要点段（无首行缩进的悬挂列表段） */
function item(text) {
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    indent: { left: 480, hanging: 0 },
    spacing: { line: 360 },
    children: [new TextRun({ text, size: 24, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
  });
}

/* ---------- 封面 ---------- */
function safeText(v, ph) { return v && String(v).trim() ? v : ph; }
function buildAcademicCover(info) {
  const infoRows = [
    ["学　院", safeText(info.college, "【学院名称】")],
    ["专　业", safeText(info.major, "【专业名称】")],
    ["姓　名", safeText(info.author, "【姓名】")],
    ["学　号", safeText(info.studentId, "【学号】")],
    ["指导教师", safeText(info.advisor, "【指导教师】")],
  ];
  const infoTable = new Table({
    width: { size: 60, type: WidthType.PERCENTAGE },
    alignment: AlignmentType.CENTER,
    borders: { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB },
    rows: infoRows.map(([label, value]) => new TableRow({
      cantSplit: true,
      children: [
        new TableCell({
          width: { size: 35, type: WidthType.PERCENTAGE },
          borders: { bottom: { style: BorderStyle.SINGLE, size: 1, color: "000000" }, top: NB, left: NB, right: NB },
          margins: { top: 60, bottom: 60, left: 120, right: 120 },
          children: [new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [new TextRun({ text: label + "：", size: 28, font: { eastAsia: EA_HEAD, ascii: "Times New Roman" } })],
          })],
        }),
        new TableCell({
          borders: { bottom: { style: BorderStyle.SINGLE, size: 1, color: "000000" }, top: NB, left: NB, right: NB },
          margins: { top: 60, bottom: 60, left: 120, right: 120 },
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ text: value, size: 28, font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
          })],
        }),
      ],
    })),
  });
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1200, after: 400, line: Math.ceil(22 * 23), lineRule: "atLeast" },
      children: [new TextRun({ text: safeText(info.school, "【大学名称】"), size: 44, bold: true, font: { eastAsia: EA_HEAD } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 800, line: Math.ceil(18 * 23), lineRule: "atLeast" },
      children: [new TextRun({ text: "软件工程课程设计报告", size: 36, font: { eastAsia: EA_HEAD } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200, line: Math.ceil(18 * 23), lineRule: "atLeast" },
      children: [new TextRun({ text: info.title, size: 36, bold: true, font: { eastAsia: EA_HEAD, ascii: "Times New Roman" } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 1200, line: Math.ceil(16 * 23), lineRule: "atLeast" },
      children: [new TextRun({ text: info.titleEN, size: 32, font: { ascii: "Times New Roman" } })] }),
    infoTable,
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1200, line: Math.ceil(14 * 23), lineRule: "atLeast" },
      children: [new TextRun({ text: info.date, size: 28, font: { eastAsia: EA_BODY } })] }),
  ];
}

/* ---------- 页眉页脚 ---------- */
function buildHeader(title) {
  return new Header({ children: [
    new Paragraph({ alignment: AlignmentType.CENTER,
      border: { bottom: { style: BorderStyle.SINGLE, size: 1, color: "000000" } },
      children: [new TextRun({ text: title, size: 18, color: "333333", font: { ascii: "Times New Roman", eastAsia: EA_BODY } })],
    }),
  ] });
}
function buildPageNumberFooter() {
  return new Footer({ children: [
    new Paragraph({ alignment: AlignmentType.CENTER,
      children: [
        new TextRun({ text: "- ", size: 21, font: { ascii: "Times New Roman" } }),
        new TextRun({ children: [PageNumber.CURRENT], size: 21, font: { ascii: "Times New Roman" } }),
        new TextRun({ text: " -", size: 21, font: { ascii: "Times New Roman" } }),
      ],
    }),
  ] });
}

const THESIS = "AETHERIS 医学影像存档与通信系统的设计与实现";
const pgSize = { width: 11906, height: 16838 };
const pgMargin = { top: 1440, bottom: 1440, left: 1701, right: 1417, header: 850, footer: 992 };

/* =============================================================
 * 正文内容
 * ============================================================= */

/* ---- 第一章 绪论 ---- */
const ch1 = [
  h1("第一章 绪论"),
  h2("1.1 研究背景与意义"),
  body("医学影像存档与通信系统（Picture Archiving and Communication System，PACS）是数字化医院影像科室的核心基础设施，负责影像设备产生的 DICOM 数据的接收、归档、索引、调阅与分发，并与放射科信息系统（RIS）和医院信息系统（HIS）协作完成检查申请、报告撰写与审核签发的完整临床闭环。随着 CT、MR 等断层成像设备扫描层厚不断变薄，单次检查的影像数据量持续增长，影像数据的可靠归档、快速调阅与结构化报告对系统性能与工程可靠性提出了很高的要求。"),
  body("商业 PACS 长期由国际厂商主导，产品功能完善但价格昂贵、定制困难，且源代码封闭使科研与教学机构难以深入理解其内部机制；开源 PACS（如 Orthanc、dcm4chee）降低了准入门槛，但前者面向轻量场景、缺少完整的临床工作流支持，后者部署复杂、同样不带面向诊断的桌面阅片客户端。对于教学与科研场景，一个覆盖 DIMSE 与 DICOMweb 双协议接入、患者工作列表、2D/MPR/体渲染阅片、质控、报告撰写与审核签发、管理治理全流程，同时源码开放、可在单机部署运行的系统，具有明显的教学与工程实践价值。"),
  body("本课程设计实现并系统化整理了 AETHERIS 医学影像平台。该平台以 Rust 语言实现 PACS 服务核心，以共享的 Tauri 桌面与 Web 客户端提供阅片工作台，覆盖从影像接入到审核报告的完整临床工作流，并在 v1.0.0 形成受控单机构稳定发布基线。本报告按照软件工程的方法，完整给出该系统的需求分析、竞品调研、架构与数据设计、关键算法、实现要点与测试验证结果。"),
  h2("1.2 国内外研究与竞品现状"),
  body([run("在开源社区，Orthanc 是最具代表性的轻量级 DICOM 服务器，其自包含、易部署的特性和插件生态使其成为研究与快速原型的常用选择"), citeMark(2), run("；dcm4chee-arc-light 则定位企业级 PACS 与厂商中立归档（VNA），提供 HL7 支持与 IOCM 等完整标准合规能力，但依赖 LDAP 与 WildFly 中间件，部署与运维复杂度较高"), citeMark(3), run("。两者的共同不足是均不内置面向诊断的桌面阅片客户端，结构化报告与审核签发等临床工作流需要额外集成 RIS 才能闭环。")]),
  body([run("商业市场上，GE HealthCare（Centricity）、Philips（IntelliSpace PACS）、Siemens（syngo）、Fujifilm（Synapse）、Agfa（Enterprise Imaging）与 Sectra 等厂商占据主要份额，据 Definitive Healthcare 统计，GE Centricity 按装机量计曾占美国市场 30% 以上"), citeMark(5), run("；KLAS 2024 满意度调研显示 Sectra 与 Fujifilm 处于领先位置，而 GE、Philips 的存量客户换标评估最活跃"), citeMark(6), run("。国内市场方面，IDC 发布的中国医学影像信息系统市场份额报告显示东软、卫宁、联影位居前三"), citeMark(4), run("，其中联影以设备与 AI PACS 一体化策略快速发展。上述商业产品功能成熟，但均属封闭系统，不适合作为软件工程教学的分析与改造对象。")]),
  ...threeLine("表 1-1 代表性 PACS 系统与本系统对比",
    ["系统", "类别", "主要优势", "主要局限"],
    [
      ["Orthanc", "开源（轻量）", "单二进制易部署，插件生态，REST API", "无桌面阅片端，临床工作流弱"],
      ["dcm4chee-arc", "开源（企业级）", "HL7/IOCM 全标准，VNA 能力", "依赖 LDAP/WildFly，部署复杂"],
      ["GE Centricity", "商业", "装机量大，生态成熟", "封闭昂贵，满意度一般，换标活跃"],
      ["Sectra / Fujifilm", "商业", "KLAS 满意度领先", "封闭系统，国内份额有限"],
      ["东软 / 卫宁 / 联影", "国内商业", "本地化与集成能力强，份额前三", "同样不开放源代码"],
      ["AETHERIS（本系统）", "开源自研", "全流程闭环，桌面+Web 双端，源码开放", "单机构定位，未经真实医院验收"],
    ],
    [16, 14, 36, 34]),
  h2("1.3 本设计的主要工作"),
  body("本设计的工作覆盖软件工程的完整生命周期，可归纳为以下五点："),
  item("（1）需求工程：梳理影像互联、临床工作流、阅片量化、平台治理四个需求域共 29 项功能性需求与五类非功能性需求，形成编号化需求基线（FR-01～FR-29）。"),
  item("（2）架构设计：设计服务端单进程（pacsd）+ 共享桌面/Web 客户端的三产品分离架构，划分 10 个 Rust 工作区 crate，实现协议、领域逻辑、存储、数据访问与 Web API 的分层解耦。"),
  item("（3）数据设计：以 45 个追加式 SQL 迁移构建患者-检查-序列-实例四级影像模型与报告、质控、申请单、作业队列等 30 余张表，通过修订号乐观并发与机构隔离约束保证一致性。"),
  item("（4）关键算法与机制：实现先落盘后应答的可靠入库顺序、SOP 实例幂等、SKIP LOCKED 租约式后台作业、DICOM 字符集宽容解码、多层 LRU 缓存与双向帧预取、三平面 MPR 重采样等核心机制。"),
  item("（5）测试验证：建立 Rust 单元测试、PostgreSQL 集成测试、HTTP 集成测试、DCMTK 互操作验收、前端 Vitest 与 Playwright 视觉验收的多层测试体系，形成 v1.0.0 稳定发布基线。"),
  h2("1.4 报告组织结构"),
  body("本报告共分六章。第一章绪论，介绍背景、竞品现状与主要工作；第二章需求分析，给出功能性需求、非功能性需求与临床工作流模型；第三章系统设计，包括总体架构、部署架构、模块划分、数据库设计与关键算法；第四章系统实现，介绍技术栈、服务端与客户端实现要点及界面展示；第五章系统测试，给出测试策略、单元测试、互操作验收、视觉验收与性能基准结果；第六章总结与展望。文末列出参考文献。"),
];

/* ---- 第二章 需求分析 ---- */
const ch2 = [
  h1("第二章 需求分析"),
  h2("2.1 业务背景与问题定义"),
  body("目标场景为单一医疗机构内的影像科数字化业务。技师在检查前登记检查申请；影像设备通过 DICOM DIMSE 协议向系统推送影像；质控人员对影像完整性进行质量控制；报告医生在工作列表中领取检查、调阅影像并撰写结构化报告；审核医生对提交的报告进行审核，签发或退回修改；管理员负责设备、账号、权限与系统治理。系统需要解决的核心问题包括：设备异构（不同厂商设备对 DICOM 字符集等标准的实现差异）、数据可靠性（入库应答即意味着数据可长期取回）、并发正确性（多名医生同时领取与撰写报告时的冲突控制）以及全流程可审计。"),
  h2("2.2 功能性需求"),
  body("通过用例分析与领域驱动的方法，将系统需求划分为影像互联、临床工作流、阅片与量化、平台治理四个域，形成如表 2-1 所示的功能性需求基线，共 29 项。其中 FR-22（DICOM SEG 标准发布）与 FR-23（服务端 AI 推理）在 v1.0.0 中明确为未实现项，保留需求编号以保持基线完整。"),
  ...threeLine("表 2-1 功能性需求基线（FR-01～FR-29）",
    ["编号", "需求域", "需求描述", "状态"],
    [
      ["FR-01", "影像互联", "DICOM 连接性检查（C-ECHO SCP），校验 AE Title 与端口", "已实现"],
      ["FR-02", "影像互联", "可靠影像接收（C-STORE SCP），文件持久化并提交事务后才应答成功", "已实现"],
      ["FR-03", "影像互联", "DICOMweb STOW-RS 上传通道", "已实现"],
      ["FR-04", "影像互联", "入库幂等与冲突检测：同 SOP 同内容幂等成功，同 SOP 异内容拒绝", "已实现"],
      ["FR-05", "影像互联", "DIMSE 分级查询（C-FIND），支持患者/检查/序列/图像四级与分页", "已实现"],
      ["FR-06", "影像互联", "DICOMweb 实例/元数据/帧获取（WADO-RS）", "已实现"],
      ["FR-07", "临床工作流", "患者工作列表聚合查询，支持检索与分页", "已实现"],
      ["FR-08", "临床工作流", "身份认证与会话管理，刷新令牌轮换与重放检测", "已实现"],
      ["FR-09", "临床工作流", "固定角色权限与机构隔离，所有查询携带机构条件", "已实现"],
      ["FR-10", "阅片量化", "本地与远程影像调阅", "已实现"],
      ["FR-11", "阅片量化", "图像操作：窗宽窗位、缩放、平移、翻转、旋转、反色", "已实现"],
      ["FR-12", "阅片量化", "空间重建：MPR 三平面与 MIP/MinIP", "已实现"],
      ["FR-13", "阅片量化", "定量工具：长度、角度、CT 值探针、ROI 统计", "已实现"],
      ["FR-14", "阅片量化", "共享标注：多端同步、冲突检测、软删除", "已实现"],
      ["FR-15", "阅片量化", "掩膜分割（第一版）：RLE 编码、逐层修订", "已实现"],
      ["FR-16", "平台治理", "临床 DICOM 标签修订：预览、一次性确认令牌、后台作业", "已实现"],
      ["FR-17", "平台治理", "版本化修订与回滚：不覆盖原始文件，历史不可销毁", "已实现"],
      ["FR-18", "平台治理", "批量导入导出：分块断点续传、ZIP+清单", "已实现"],
      ["FR-19", "平台治理", "DICOM 路由：DIMSE/STOW 目的地、规则、重试、死信", "已实现"],
      ["FR-20", "平台治理", "生命周期治理：热/冷/隔离分层、策略、法务冻结、审批清除", "已实现"],
      ["FR-21", "平台治理", "操作审计：全量动作、结果、对象 UID 与来源信息", "已实现"],
      ["FR-22", "平台治理", "标准 DICOM SEG 发布", "未实现"],
      ["FR-23", "平台治理", "服务端 AI 推理", "未实现"],
      ["FR-24", "阅片量化", "GPU 三维体渲染（WebGL2 约束下实现）", "已实现"],
      ["FR-25", "平台治理", "来源设备管理：按 Calling AE + IP 审批", "已实现"],
      ["FR-26", "临床工作流", "医生设备数据范围授权（device grant）", "已实现"],
      ["FR-27", "临床工作流", "当日工作列表与独占领取", "已实现"],
      ["FR-28", "临床工作流", "诊断报告工作流：草稿/提交/审核/退回/签发/修订，签发版本不可变", "已实现"],
      ["FR-29", "临床工作流", "外部 API 检查器", "已实现"],
    ],
    [10, 14, 62, 14], 18),
  h2("2.3 非功能性需求"),
  body("非功能性需求从可靠性、安全性、互操作性、性能与资源边界、可维护性五个方面定义，如表 2-2 所示。其中可靠性需求直接决定了第三章所述的入库顺序设计与后台作业租约机制。"),
  ...threeLine("表 2-2 非功能性需求",
    ["类别", "需求描述"],
    [
      ["可靠性", "C-STORE 成功应答必须意味着文件已 fsync 落盘且数据库事务已提交；不出现半层级数据；长任务崩溃后可凭租约恢复；重复提交不产生重复作业"],
      ["安全性", "客户端永不接触数据库凭据；全链路 TLS + Bearer 令牌 + 权限校验；口令使用 Argon2id 慢哈希；刷新令牌仅存 SHA-256 摘要；对外部 UID、路径、压缩包做穿越与炸弹防护"],
      ["互操作性", "遵循 DICOM PS3.4/PS3.7/PS3.10/PS3.18：命令集 Implicit VR LE、DICOMweb 帧号从 1 起、DICOM JSON 模型；与 DCMTK 工具链互操作验证"],
      ["性能与资源边界", "显式上限：DIMSE 数据集与 128 KiB 入站 PDU、查询结果上限、上传分块 8 MiB/单文件 1 GiB、MPR 体积 768 MiB、前端帧缓存约 128 MiB、Rust 侧约 512 MiB；解码与 MPR 不占用异步执行器"],
      ["可维护性", "协议/领域/数据库/存储/UI 解耦；迁移只增不改；工作区禁止 unsafe；单元+集成+互操作+静态检查四类工程检查"],
    ],
    [16, 84], 18),
  h2("2.4 系统用例与临床工作流"),
  body("系统的核心用例链构成从检查申请到审核报告的临床闭环，涉及技师/申请医生、影像设备与系统、质控员、报告医生、审核医生五类角色。如图 2-1 所示：技师创建检查申请后，影像经 DIMSE 入库并自动创建质控记录；质控员判定通过后检查进入诊断队列；报告医生领取检查、调阅影像并按模板撰写结构化报告（可借助大语言模型起草初稿），提交送审；审核医生签发（生成不可变签名版本）或退回（附退回原因，作者修改后必须重新送审）；签发后申请单完成并计入工作量统计。同一检查标识贯穿全流程，实现端到端可追溯。"),
  ...figure(path.join(FIG, "fig-workflow.png"), "图 2-1 临床工作流泳道图", 560),
];

/* ---- 第三章 系统设计 ---- */
const ch3 = [
  h1("第三章 系统设计"),
  h2("3.1 总体架构设计"),
  body("系统采用服务端单体、客户端双形态的架构。服务端 pacsd 是唯一的权威进程，同时承载 DIMSE 服务（接收、查询、检索）与 HTTPS API（axum 实现，承载认证、工作列表、报告、质控、管理台等全部临床与治理接口），后台作业 Worker 与本地 AI 能力以进程内组件形式存在，共享同一数据库连接池。客户端分为远程桌面 Viewer（Tauri 2，Windows/macOS）与 Web Viewer（浏览器静态部署）两种形态，二者复用同一套 TypeScript 代码与 Service API。数据层由 PostgreSQL（元数据、报告、审计、作业队列）与 DICOM 对象存储（文件系统，逐文件 fsync）构成。总体架构如图 3-1 所示。"),
  ...figure(path.join(FIG, "fig-architecture.png"), "图 3-1 系统总体架构", 560),
  body("该架构的关键决策有三点。其一，服务端保持单进程：单机构规模下避免了分布式一致性负担，DIMSE 与 HTTPS 共享同一份领域逻辑与事务边界；其二，客户端不持有任何持久化数据权威，工作流状态与权限全部由服务端拥有，保证可审计；其三，对象存储采用两级 SHA-256 哈希分目录的内容寻址布局，配合 SOP 实例唯一约束实现天然幂等。此外系统保留一个单机本地版（Local Edition）用于离线演示与开发，其数据不与 Service 部署互通。"),
  h2("3.2 模块划分设计"),
  body("服务端按协议、领域、数据、存储的边界划分为 10 个 Rust 工作区 crate，全工作区启用 unsafe_code = forbid，如表 3-1 所示。"),
  ...threeLine("表 3-1 服务端模块划分",
    ["模块", "职责"],
    [
      ["pacs-core", "领域模型与共享原语"],
      ["pacs-dimse", "DICOM DIMSE 协议栈：C-ECHO/C-STORE/C-FIND/C-MOVE/C-GET 服务端与检索客户端"],
      ["pacs-store", "对象存储：临时文件 + fsync + 原子改名，两级哈希分目录，流式 SHA-256"],
      ["pacs-db", "数据访问层：45 个追加式迁移、SQLx 查询、事务与乐观并发"],
      ["pacs-auth", "认证授权：Argon2id、JWT 访问令牌、刷新令牌轮换、登录与 API Key 限流"],
      ["pacs-web", "HTTPS API：axum 路由与临床、QIDO/WADO/STOW、生命周期、转换、LLM 起草等模块"],
      ["pacs-codec", "DICOM 编解码，约定仅经 spawn_blocking 调用"],
      ["pacs-ai", "本地 AI 插件目录与分割推理"],
      ["pacsd", "服务守护进程：配置、TLS、双协议监听装配"],
      ["aetheris-launcher", "桌面端本地版启动器"],
    ],
    [22, 78], 20),
  h2("3.3 部署架构设计"),
  body("生产部署采用 Docker Compose 单机拓扑，如图 3-2 所示。桌面 Viewer 与浏览器经 Nginx TLS 反向代理（443）访问 pacsd 的 8443 端口；影像设备通过 DIMSE 104/11112 端口直连 pacsd；PostgreSQL 与存储卷仅绑定回环地址，不对外暴露；每日由 backup-v1.sh 脚本完成数据库转储与存储快照并异机保存。服务端提供 /healthz 与 /readyz 探针，Compose 就绪检查使用 /readyz。"),
  ...figure(path.join(FIG, "fig-deployment.png"), "图 3-2 部署架构（Docker Compose）", 560),
  h2("3.4 数据库设计"),
  h3("3.4.1 概念模型"),
  body("核心概念模型如图 3-3 所示：检查申请与检查为一对一绑定；检查（studies）为聚合根，下辖序列与实例两级；每个检查至多一份诊断报告，报告拥有多个不可变的签名版本；后台作业队列为独立实体，服务转换、导入导出、路由、生命周期等异步任务。机构（institution）作为租户键存在于几乎所有业务表上，构成行级隔离的基础。"),
  ...figure(path.join(FIG, "fig-er.png"), "图 3-3 核心数据模型 ER 图", 560),
  h3("3.4.2 核心表设计"),
  ...threeLine("表 3-2 核心数据表设计摘要",
    ["表", "关键字段与约束"],
    [
      ["institutions", "id、code、name、timezone、LLM 配置；租户键"],
      ["patients", "institution_id + patient_id 唯一；name_normalized 支持 C-FIND 通配"],
      ["studies", "study_instance_uid 唯一；modalities 数组 GIN 索引；number_of_instances 随入库事务重算"],
      ["series", "series_instance_uid 唯一；source_device_fk 记录来源设备；source_status 标记可信/待核/遗留"],
      ["instances", "sop_instance_uid 唯一；storage_path、file_sha256、current_version_id 指向版本链"],
      ["dicom_instance_versions", "不可变版本链：version_number、派生类型、像素 SHA-256、原因与操作者"],
      ["users / refresh_tokens", "Argon2id 哈希；刷新令牌仅存 SHA-256 摘要，轮换链 replaced_by"],
      ["diagnostic_reports / report_versions", "一检查一报告；status 六态（draft/submitted/under_review/returned/signed/amending）；签发版本不可变"],
      ["study_qc / study_qc_events", "当前态 + 不可变事件流；revision 乐观锁；异常态强制错误类型与备注"],
      ["exam_requests", "患者快照、模态/部位、临床指征；UNIQUE(study_fk) 一检查一申请"],
      ["background_jobs / items", "kind/status、idempotency_key 条件唯一、lease_owner/lease_expires_at 租约、进度计数"],
      ["audit_log", "动作、结果、四类对象 UID 冗余快照、来源 IP、detail JSONB，部分索引"],
    ],
    [26, 74], 18),
  h3("3.4.3 迁移演进策略"),
  body("数据库采用只增不改的追加式迁移策略，自 0001 至 0045 共 45 个迁移，演进脉络如表 3-3 所示。该策略保证了任意历史版本数据库可平滑升级，v1.0.0 发布门禁包含 0037 至 0045 的存量数据升级验证。"),
  ...threeLine("表 3-3 迁移演进脉络",
    ["阶段", "迁移区间", "主要内容"],
    [
      ["影像核心", "0001–0002", "影像四级模型、账号、审计"],
      ["标签修订", "0003–0006", "版本化标签修订与运行时"],
      ["协作与队列", "0007–0011", "共享标注、后台作业、服务账号、传输任务"],
      ["路由与治理", "0012–0018", "路由目的地/规则/投递、观测对端、生命周期、分割"],
      ["临床工作流", "0019–0029", "设备、工作项、报告及版本、审核流、模板、检索索引"],
      ["平台扩展", "0030–0037", "密码重置审批、检查申请、外部检索、质控、路由设备关联"],
      ["报告智能化", "0038–0045", "25 个真实世界报告模板、快捷选项、AI 起草记录、机构 LLM 配置、快捷键偏好"],
    ],
    [16, 16, 68], 20),
  h2("3.5 关键算法与机制设计"),
  h3("3.5.1 先落盘后应答的可靠入库顺序"),
  body("C-STORE 的成功应答（状态码 0x0000）在 DICOM 语义上是对发送方的承诺：设备收到成功应答后即可删除本地副本。因此入库顺序被严格约定为：先写临时文件并 fsync，再在单事务中提交元数据，最后才返回成功。若先写库后落盘，一次断电就会产生库中有记录而盘上无文件的影像，查得到却取不回，比明确失败更糟。反之，落盘成功而入库失败时盘上会留下孤儿文件，这是有意取舍：宁可多一个可定期核对的孤儿文件，不能少一份影像。"),
  h3("3.5.2 SOP 实例幂等与冲突检测"),
  body("以 (institution, sop_instance_uid) 为幂等键，配合文件 SHA-256 构成两级判定：同 SOP 实例且同内容哈希的重复传输直接返回幂等成功；同 SOP 实例但内容哈希不同则拒绝入库并报告冲突。该机制使设备端重传、网络重试都不会产生重复数据，也为未来分布式部署下的至少一次投递语义奠定基础。"),
  h3("3.5.3 SKIP LOCKED 租约式后台作业"),
  body("后台作业领取采用单条语句完成的原子租约：WITH candidate AS (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE ... SET status=running, lease_owner, lease_expires_at。多个 Worker 并发领取时互不阻塞也不会重复执行；Worker 心跳续租，进程崩溃后租约到期，作业被恢复例程重新捡起。幂等键的条件唯一约束进一步保证重复提交不产生重复作业。"),
  h3("3.5.4 修订号乐观并发控制"),
  body("质控状态、报告、工作项、快捷键偏好等并发热点统一采用修订号乐观并发：读取时携带 revision，更新语句附加 WHERE revision = 期望值，命中 0 行即返回冲突并以 HTTP 409 暴露；工作项领取则用单条条件 UPDATE（WHERE status=pending AND revision=期望）实现独占领取。相比悲观锁，该模式在医疗场景下宁可不执行也不产生脏写，且冲突可被客户端明确感知与重试。"),
  h3("3.5.5 DICOM 字符集宽容解码"),
  body("针对国内设备普遍存在的字符集声明缺失或错标问题，入库时对特定字符集标签进行第二遍校验：先按声明的 ISO-2022 系列解析，失败后依次尝试严格 UTF-8 与 GB18030 回退，并以中日韩字符置信度检查确认，最后将修正结果写入索引。该机制解决了中文患者姓名乱码入库的历史顽疾。"),
  h3("3.5.6 多层缓存与双向帧预取"),
  body("阅片客户端建立三层字节预算 LRU 缓存：浏览器侧约 128 MiB 帧缓存（TTL 3 分钟）、Tauri 侧 MPR 切片缓存 192 MiB 与渲染结果缓存 256 MiB。帧预取从当前帧向两侧交替展开（±1、±2……），以 3 路协作工作池按序列分组执行，并以代数计数器与 AbortController 取消过期预取；同一帧的并发请求通过共享 Promise 去重。实测中等规模 CT 序列翻片基本命中本地缓存。"),
  h3("3.5.7 MPR 三平面重采样"),
  body("多平面重建以序列的方向余弦与像素间距建立患者坐标系，对轴/冠/矢三个平面按三线性插值重采样；对方向不规则的序列（层距不均、方向不一致）直接拒绝重建而非猜测排序，从源头避免产生误导性图像。GPU 路径由 three.js WebGL 渲染器承担，与 2D Canvas 路径分离。"),
  h3("3.5.8 医生驱动的大模型报告起草"),
  body("报告起草采用医生主动触发的辅助模式：医生完成结构化录入后，系统将去标识化的模板字段提交给机构配置的 OpenAI 兼容接口生成初稿；机构级 API 密钥以 AES-256-GCM 封存，调用过程记录输入输出哈希与模型版本形成溯源；AI 产物标注来源、不自动签发、不影响阳性与危急值判定，医生审阅修改后方可保存或提交。"),
];

/* ---- 第四章 系统实现 ---- */
const ch4 = [
  h1("第四章 系统实现"),
  h2("4.1 技术栈选型"),
  body("系统技术栈以内存安全与工程可靠性为首要考量，服务端全 Rust、客户端 TypeScript，如表 4-1 所示。"),
  ...threeLine("表 4-1 技术栈",
    ["层次", "技术", "选型理由"],
    [
      ["语言", "Rust 1.97（edition 2024）", "内存与线程安全，无 GC 停顿，适合协议解析与高并发 IO"],
      ["异步运行时", "Tokio", "每连接一个任务的隔离模型，阻塞工作经 spawn_blocking 卸载"],
      ["Web 框架", "axum", "与 Tokio 生态一致，类型安全路由"],
      ["数据访问", "SQLx（PostgreSQL）", "编译期校验 SQL，无 ORM 抽象泄漏"],
      ["DICOM", "dicom-rs 0.10 生态", "纯 Rust 的 DICOM 对象与 DIMSE 基础"],
      ["桌面框架", "Tauri 2", "以系统 WebView 承载前端，安装包小、内存占用低"],
      ["前端", "TypeScript + Vite + three.js", "共享桌面/Web 双端，three.js 承担 GPU MPR/体渲染"],
      ["数据库", "PostgreSQL 14+", "事务、行级锁、SKIP LOCKED、JSONB 与部分索引"],
      ["互操作验收", "DCMTK 3.7 工具链", "业界事实标准的第三方互操作参照"],
    ],
    [14, 28, 58], 18),
  body("代码规模方面，服务端 Rust 约 16.1 万行（含测试），前端 TypeScript 约 2.7 万行、54 个源文件，另有 10 个 Playwright 视觉验收脚本。全部工程检查（cargo fmt、cargo check、clippy -D warnings、workspace 测试）在 CI 中强制执行。"),
  h2("4.2 服务端实现要点"),
  body("DIMSE 服务为每个连接建立独立的 Tokio 任务，单个异常连接不影响其他连接；DIMSE 与 HTTPS 两个监听并行运行。数据库连接池上限 16 连接、获取超时 5 秒。编解码、转换执行、导出打包等 CPU 密集工作全部经 spawn_blocking 脱离异步执行器，避免阻塞事件循环。C-MOVE 检索按协商的最大子操作数建立信号量实施背压，以 JoinSet 并发回传。登录按用户名做 15 分钟窗口、5 次失败的限流，并对不存在用户执行假哈希校验以防御时序侧信道。"),
  h2("4.3 客户端实现要点"),
  body("桌面与 Web 客户端共享同一套 TypeScript 源码，通过特性开关区分 Tauri IPC 与 HTTP 通道。桌面端帧数据经自定义 pacs-frame:// 二进制协议读取，避免大体积 Base64 编码；快捷键按 Windows/Linux 与 macOS 分平台配置并支持冲突检测；报告窗口、质控窗口与管理台为独立窗口，主窗口专注阅片。管理台将设备、外部 PACS、观测对端、路由、转换任务、生命周期、账号权限、密码重置审核、工作量与机构设置收敛为左侧固定功能区的独立工作台。"),
  h2("4.4 系统界面展示"),
  body("以下界面截图取自 2026 年 8 月 30 日的真实运行环境（AETHERIS Service 部署实例，内含 6 项检查、46 个序列、3226 个实例的 DCMTK 模拟器脱敏演示数据），分别以 viewer（查看者，管理员权限）与 doctor（放射科医生）账户登录后截取，覆盖登录、患者工作列表、MPR 与体渲染阅片、报告撰写与审核、影像质控、检查申请与管理台等核心工作流。其中图 4-5 的 AI 分割功能依赖本地 AI 插件，演示环境未安装，该图取自带验收夹具的界面截图。"),
  ...figure(path.join(REAL, "04-01-login.png"), "图 4-1 登录界面（服务器地址与 CA 证书配置）", 500),
  ...figure(path.join(REAL, "04-02-worklist.png"), "图 4-2 患者工作列表（真实演示数据：6 项检查，报告状态徽标与申请单入口）", 520),
  ...figure(path.join(REAL, "04-03-mpr.png"), "图 4-3 GPU MPR 多平面重建（真实 MR 腹部数据，轴/冠/矢三平面联动）", 520),
  ...figure(path.join(REAL, "04-04-vr.png"), "图 4-4 三维体渲染视图（真实 MR 体数据，软组织预设）", 520),
  ...figure(path.join(DEMO, "main/mask-ai-desktop.png"), "图 4-5 本地 AI 分割掩膜（验收夹具）", 520),
  ...figure(path.join(REAL, "04-06-report-author.png"), "图 4-6 报告撰写窗口（待书写检查，结构化录入与所见即所得预览分离）", 500),
  ...figure(path.join(REAL, "04-07-report-review.png"), "图 4-7 审核医生报告审阅窗口（审核中状态，逐项结构化录入与实时预览）", 500),
  ...figure(path.join(REAL, "04-08-qc.png"), "图 4-8 影像质控工作台（来源设备可信状态与开始质控入口）", 520),
  ...figure(path.join(REAL, "04-09b-exam-form.png"), "图 4-9 检查申请单创建表单", 500),
  ...figure(path.join(REAL, "04-10-admin-overview.png"), "图 4-10 管理员工作台运行概览（真实统计：已启用设备、检查源、账号数）", 520),
  ...figure(path.join(REAL, "04-11-admin-retrieval.png"), "图 4-11 管理员工作台外部 PACS 检索", 520),
];

/* ---- 第五章 系统测试 ---- */
const ch5 = [
  h1("第五章 系统测试"),
  h2("5.1 测试策略与测试矩阵"),
  body("系统建立八类互补的测试手段，覆盖从单元到跨系统互操作的各验证层级，如表 5-1 所示。发布门禁要求全部手段通过，任何 Playwright 脚本出现 pageerror 即判失败。"),
  ...threeLine("表 5-1 测试矩阵",
    ["测试类型", "对象与内容", "工具"],
    [
      ["Rust 单元测试", "几何计算、缓存、协议解析等领域逻辑", "cargo test"],
      ["PostgreSQL 集成测试", "迁移、事务、约束、隔离与并发竞争", "cargo test + 真实 PG"],
      ["HTTP 集成测试", "API 契约、权限、错误码", "cargo test"],
      ["DCMTK 互操作验收", "第三方工具链对 DIMSE/DICOMweb 的互操作", "echoscu/findscu/storescu 等"],
      ["字节保真测试", "入库前后 DICOM 数据集字节一致性", "cargo test"],
      ["前端单元测试", "几何、标注、预取、快捷键、富文本等模块", "Vitest"],
      ["浏览器视觉验收", "登录、队列、报告、质控、申请单、管理台全流程", "Playwright"],
      ["静态与构建检查", "格式、类型、告警、生产构建", "fmt/clippy/tsc/vite build"],
    ],
    [22, 50, 28], 20),
  h2("5.2 单元与集成测试结果"),
  body("前端 Vitest 测试 15 个文件共 78 个用例全部通过，并完成生产构建验证；Rust 工作区在 fmt、check、clippy -D warnings 全部通过的基础上，全量 cargo test 通过，其中 PostgreSQL 集成测试与 DCMTK 互操作测试真实执行。集成测试覆盖的关键竞争场景包括：两名技师以相同修订号提交质控判定时仅一人成功、报告批准与退回的竞争仅有单一赢家、跨机构外键隔离、刷新令牌重放检测、同 SOP 异内容冲突拒绝、压缩包路径穿越与压缩炸弹防护、法务冻结对清除流程的暂停等。GitHub CI 流水线全绿。"),
  h2("5.3 DCMTK 互操作验收"),
  body("v1.0.0 发布门禁包含 8 项命名化 DCMTK 互操作验收（tools/dcmtk-v1-acceptance.sh），每项独立保留日志与退出码，任一非零即门禁失败，结果如表 5-2 所示，全部通过。"),
  ...threeLine("表 5-2 DCMTK 互操作验收项",
    ["验收项", "验证内容"],
    [
      ["dimse_interop", "C-ECHO/C-STORE 与 storescu 的互操作与应答语义"],
      ["find_interop", "C-FIND 分级查询与 findscu 交互"],
      ["retrieve_interop", "C-MOVE/C-GET 检索，含 Pending/成功双实例与目的地白名单"],
      ["router_dimse_interop", "路由目的地投递与 DIMSE 转发"],
      ["qido_interop", "QIDO-RS 检索与 DICOM JSON 输出"],
      ["wado_interop", "WADO-RS 实例/元数据/帧获取"],
      ["byte_fidelity", "入库前后字节保真校验"],
      ["startup", "冷启动、迁移与自签证书流程"],
    ],
    [28, 72], 20),
  h2("5.4 浏览器视觉验收"),
  body("10 个 Playwright 视觉验收脚本驱动登录、患者工作列表、阅片工具栏、MPR、体渲染、AI 掩膜、报告工作台、报告审核闭环、质控、检查申请、密码重置与管理台全部 13 个栏目，共生成 71 张带断言的界面截图（本报告图 4-1 至图 4-11 摘自该截图集）。管理台在 1440×960 与 980×720 视口下均无横向溢出，路由健康请求挂起时导航返回概览保持在 2 秒以内。"),
  h2("5.5 性能基准"),
  body("仓库提供入库基准工具 bench_ingest，以 cargo run --release -p pacsd --example bench_ingest -- 200 8 512 参数化实例数、并发数与像素边缘进行入库吞吐压测。系统对性能的验证口径是资源边界约束下的正确性（第 2.3 节）而非跨硬件帧率数字，官方文档明确不宣称未在本机测得的临床帧率指标。"),
  h2("5.6 已知边界与未覆盖项"),
  body("v1.0.0 为受控单机构稳定版本，其证据边界需要明确：互操作证据来自合成数据与 DCMTK 模拟器，不宣称真实医院设备、法规或临床验收；安装包签名、公证、实机升级验证需在对应平台流水线完成后方可作为分发制品宣称；PDF/HL7 输出、危急值闭环、事务性发件箱（outbox）尚未实现。系统定位为与医院核心 PACS 并行运行的阶段一系统，不替代核心 PACS 作为唯一正式诊断系统。"),
];

/* ---- 第六章 总结与展望 ---- */
const ch6 = [
  h1("第六章 总结与展望"),
  h2("6.1 工作总结"),
  body("本课程设计完成了一个覆盖影像接入、存储、调阅、质控、结构化报告与审核签发、平台治理全流程的自研 PACS 平台，并按软件工程规范整理了完整的需求基线、架构与数据设计、关键算法和多层测试证据。系统以约 19 万行源码实现，形成 v1.0.0 受控稳定基线：45 个追加式数据库迁移、29 项功能需求中 27 项落地、8 项 DCMTK 互操作验收全部通过、前端 78 个单元测试与 71 张视觉验收截图构成可复现的验证资产。设计上最具特色的三个决策是：先落盘后应答的入库顺序纪律、以修订号乐观并发为核心的宁拒不写一致性策略、以及医生驱动且全程溯源的大模型报告起草通道。"),
  h2("6.2 局限性"),
  body("系统当前存在三方面局限。其一，容量边界：服务端单进程与 16 连接池的默认配置面向单机构数百医生规模，面向更大并发需要调整连接池并将 WADO 响应改造为流式；其二，部署形态：对象存储基于本地文件系统，面向多机构中心化接入需要引入 S3 兼容存储、无状态接入层与消息队列，属于架构级演进；其三，验收边界：全部互操作证据来自 DCMTK 模拟器与合成数据，真实设备与法规认证不在当前门禁内，第 5.6 节所列未实现项亦需在后续版本补齐。"),
  h2("6.3 未来工作"),
  body("后续工作按三个方向展开。短期完善闭环：实现报告 PDF 与 HL7 输出、事务性发件箱与危急值通知链路；中期容量演进：存储抽象切换 S3/MinIO、实例元数据批量写入与表分区、按机构限流外部化，使单一中心平台具备接入多机构上传的能力；长期产品化：完成签名与公证流水线、真实医院试点与法规路径评估，并探索服务端 AI 推理（FR-23）与标准 DICOM SEG 发布（FR-22）。"),
];

/* ---- 参考文献 ---- */
const refs = [
  "[1] National Electrical Manufacturers Association. Digital Imaging and Communications in Medicine (DICOM) PS3.4, PS3.7, PS3.10, PS3.18[S]. Rosslyn: NEMA, 2024.",
  "[2] Jodogne S. The Orthanc ecosystem for medical imaging[J]. Journal of Digital Imaging, 2018, 31(3): 341-352.",
  "[3] dcm4che Project. dcm4chee-arc-light releases[EB/OL]. (2025-06-25)[2026-08-30]. https://github.com/dcm4che/dcm4chee-arc-light/releases.",
  "[4] IDC. 中国医学影像信息系统（PACS 和 RIS）市场份额报告[R]. 北京: IDC, 2024.",
  "[5] Definitive Healthcare. PACS install base by vendor[EB/OL]. [2026-08-30]. https://definitivehealthcare.com.",
  "[6] Radiology Business. Best in KLAS 2024 rankings released, showcasing medical imaging IT systems[EB/OL]. (2024-02-01)[2026-08-30]. https://radiologybusiness.com/topics/health-it/enterprise-imaging/imaging-informatics/best-klas-2024-rankings-released-showing-medical-imaging-it-systems.",
  "[7] Biryukov A, Dinu D, Khovratovich D. Argon2: the memory-hard function for password hashing and other applications[R]. RFC 9106, IETF, 2021.",
  "[8] Tokio Project. Tokio: asynchronous runtime for the Rust programming language[EB/OL]. [2026-08-30]. https://tokio.rs.",
  "[9] LaunchBadge. SQLx: async Rust SQL toolkit[EB/OL]. [2026-08-30]. https://github.com/launchbadge/sqlx.",
  "[10] Tauri Programme. Tauri 2 documentation[EB/OL]. [2026-08-30]. https://v2.tauri.app.",
  "[11] doob. three.js documentation[EB/OL]. [2026-08-30]. https://threejs.org/docs.",
  "[12] PostgreSQL Global Development Group. PostgreSQL 16 documentation[EB/OL]. [2026-08-30]. https://www.postgresql.org/docs/.",
  "[13] Microsoft. Playwright documentation[EB/OL]. [2026-08-30]. https://playwright.dev.",
  "[14] DICOM 咨询委员会, 等. 医学数字成像和通信标准（DICOM）中文版[S]. 北京: 中国标准出版社, 2020.",
  "[15] AWS Samples. orthanc-cdk-deployment: Orthanc with S3 plugin on AWS ECS Fargate[EB/OL]. (2024)[2026-08-30]. https://github.com/aws-samples/orthanc-cdk-deployment.",
];
const refSection = [
  h1("参考文献"),
  ...refs.map(text => new Paragraph({
    indent: { left: 420, hanging: 420 },
    spacing: { line: 360 },
    children: [new TextRun({ text, size: 21, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } })],
  })),
];

/* ---- 摘要 ---- */
const abstractCN = [
  h1("摘　要"),
  body("医学影像存档与通信系统（PACS）是数字化医院影像科室的核心基础设施，商业产品封闭昂贵，主流开源系统又缺少面向诊断的完整临床工作流。本课程设计面向单机构场景，设计并实现了一个全流程闭环的自研 PACS 平台 AETHERIS。系统以 Rust 实现服务端单体（DIMSE 与 DICOMweb 双协议接入、axum HTTPS API、租约式后台作业），以共享的 Tauri 桌面与 Web 客户端提供患者工作列表、2D/MPR/体渲染阅片、测量标注、结构化报告与审核签发、质控、检查申请和 13 栏目管理台。数据层采用 45 个追加式迁移构建四级影像模型与报告闭环，通过先落盘后应答的入库顺序、SOP 实例幂等、修订号乐观并发、SKIP LOCKED 作业租约等机制保证医疗级一致性与可审计性，并提供医生驱动、去标识化、全程溯源的大语言模型报告起草通道。测试方面建立了 Rust 单元/集成测试、DCMTK 互操作验收（8 项全部通过）、前端 78 个 Vitest 用例与 71 张 Playwright 视觉验收截图的多层验证体系。结果表明，系统在合成数据与模拟器互操作口径下达到 v1.0.0 受控稳定基线，具备教学演示与工程参考价值。"),
  new Paragraph({
    spacing: { before: 240, line: 360 },
    children: [
      new TextRun({ text: "关键词：", bold: true, size: 24, color: "000000", font: { eastAsia: EA_HEAD, ascii: "Times New Roman" } }),
      new TextRun({ text: "PACS；DICOM；Rust；临床工作流；结构化报告；软件工程", size: 24, color: "000000", font: { eastAsia: EA_BODY, ascii: "Times New Roman" } }),
      new PageBreak(),
    ],
  }),
];
const abstractEN = [
  h1("Abstract"),
  new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: 360 },
    indent: { firstLine: 480 },
    children: [new TextRun({ text: "Picture Archiving and Communication Systems (PACS) are core infrastructure of digital radiology departments. Commercial products are closed and expensive, while mainstream open-source systems lack a complete diagnostic clinical workflow. This course design presents AETHERIS, a self-developed PACS platform with an end-to-end closed workflow for a single institution. The server is a Rust monolith providing DIMSE and DICOMweb ingestion, an axum HTTPS API, and lease-based background workers; shared Tauri desktop and web clients provide the patient worklist, 2D/MPR/volume rendering viewing, measurement and annotation, structured reporting with review and signing, quality control, exam requests, and a thirteen-section administration workbench. The data layer consists of 45 append-only migrations modelling the four-level imaging hierarchy and the reporting loop. Reliability is guaranteed by a persist-before-ack ingest ordering, SOP-instance idempotency, revision-based optimistic concurrency, and SKIP LOCKED job leasing, together with a physician-driven, de-identified and fully traceable LLM drafting channel. Verification combines Rust unit and integration tests, eight DCMTK interoperability acceptance items (all passed), 78 Vitest cases, and 71 Playwright visual acceptance screenshots. The system reaches a controlled v1.0.0 stable baseline under synthetic-data and simulator interoperability criteria, suitable for teaching and engineering reference.", size: 24, font: { ascii: "Times New Roman", eastAsia: EA_BODY }, color: "000000" })],
  }),
  new Paragraph({
    spacing: { before: 240, line: 360 },
    children: [
      new TextRun({ text: "Key words: ", bold: true, size: 24, font: { ascii: "Times New Roman" }, color: "000000" }),
      new TextRun({ text: "PACS; DICOM; Rust; clinical workflow; structured reporting; software engineering", size: 24, font: { ascii: "Times New Roman" }, color: "000000" }),
      new PageBreak(),
    ],
  }),
];

/* ---- 目录 ---- */
const tocChildren = [
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 480, after: 360 },
    children: [new TextRun({ text: "目　录", bold: true, size: 32, font: { eastAsia: EA_HEAD, ascii: "Times New Roman" }, color: "000000" })],
  }),
  new TableOfContents("Table of Contents", { hyperlink: true, headingStyleRange: "1-3" }),
  new Paragraph({
    spacing: { before: 200 },
    children: [new TextRun({
      text: "注：本目录由域代码生成。文档编辑后如页码变化，请在目录上右键选择\u201c更新域\u201d以刷新页码。",
      italics: true, size: 18, color: "888888", font: { eastAsia: EA_BODY, ascii: "Times New Roman" },
    })],
  }),
];

/* =============================================================
 * 文档装配
 * ============================================================= */
const doc = new Document({
  creator: "AETHERIS Course Design",
  title: THESIS,
  styles: {
    default: {
      document: {
        run: { font: { ascii: "Times New Roman", eastAsia: EA_BODY }, size: 24, color: "000000" },
        paragraph: { spacing: { line: 360 } },
      },
      heading1: {
        run: { font: { ascii: "Times New Roman", eastAsia: EA_HEAD }, size: 32, bold: true, color: "000000" },
        paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 480, after: 360, line: 360 }, outlineLevel: 0 },
      },
      heading2: {
        run: { font: { ascii: "Times New Roman", eastAsia: EA_HEAD }, size: 30, bold: true, color: "000000" },
        paragraph: { spacing: { before: 360, after: 240, line: 360 }, outlineLevel: 1 },
      },
      heading3: {
        run: { font: { ascii: "Times New Roman", eastAsia: EA_HEAD }, size: 28, bold: true, color: "000000" },
        paragraph: { spacing: { before: 240, after: 120, line: 360 }, outlineLevel: 2 },
      },
    },
  },
  sections: [
    /* Section 1: 封面 */
    {
      properties: { page: { size: pgSize, margin: { top: 0, bottom: 0, left: 0, right: 0 } }, titlePage: true },
      children: buildAcademicCover({
        school: "【大学名称】",
        title: "AETHERIS 医学影像存档与通信系统的设计与实现",
        titleEN: "Design and Implementation of the AETHERIS Medical Imaging PACS",
        college: "【学院名称】",
        major: "【专业名称】",
        author: "【姓名】",
        studentId: "【学号】",
        advisor: "【指导教师】",
        date: "2026 年 8 月",
      }),
    },
    /* Section 2: 前置部分（摘要 + Abstract + 目录），罗马页码 */
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { size: pgSize, margin: pgMargin, pageNumbers: { start: 1, formatType: NumberFormat.UPPER_ROMAN } },
      },
      headers: { default: buildHeader(THESIS) },
      footers: { default: buildPageNumberFooter() },
      children: [
        ...abstractCN,
        ...abstractEN,
        ...tocChildren,
      ],
    },
    /* Section 3: 正文，阿拉伯页码从 1 开始 */
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { size: pgSize, margin: pgMargin, pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL } },
      },
      headers: { default: buildHeader(THESIS) },
      footers: { default: buildPageNumberFooter() },
      children: [...ch1, ...ch2, ...ch3, ...ch4, ...ch5, ...ch6],
    },
    /* Section 4: 参考文献，阿拉伯页码延续 */
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { size: pgSize, margin: pgMargin, pageNumbers: { formatType: NumberFormat.DECIMAL } },
      },
      headers: { default: buildHeader(THESIS) },
      footers: { default: buildPageNumberFooter() },
      children: refSection,
    },
  ],
});

Packer.toBuffer(doc).then(buf => {
  fs.writeFileSync(path.join(__dirname, OUT_NAME), buf);
  console.log("OK", buf.length, "bytes");
});
