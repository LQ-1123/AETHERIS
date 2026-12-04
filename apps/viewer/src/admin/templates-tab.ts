import {
  archiveAdminReportTemplate,
  createAdminReportTemplate,
  listAdminReportTemplates,
  listAdminReportTemplateVersions,
  publishAdminReportTemplate,
  saveAdminReportTemplate,
} from '../api';
import type { ReportSectionId, ReportTemplate, ReportTemplateStructure, TemplateField } from '../types';
import {
  accountInput,
  actionButton,
  checkboxLabel,
  errorMessage,
  labelled,
  renderLoading,
  type AdminTabContext,
} from './context';
import {
  REPORT_SECTION_TITLES,
  addSectionToStructure,
  cloneStructure,
  createBlankTemplateStructure,
  createDefaultField,
  formatDateTime,
  validateTemplateStructure,
} from './helpers';

let selectedTemplateId: string | null = null;
let templateSearch = '';
let templateModalityFilter = '';
let showCreateForm = false;

export function templateStatusLabel(status: string | undefined): string {
  switch (status) {
    case 'active':
      return '已发布';
    case 'draft':
      return '草稿';
    case 'archived':
      return '已归档';
    default:
      return status ?? '草稿';
  }
}

export async function renderReportTemplatesTab(ctx: AdminTabContext): Promise<void> {
  const generation = ctx.nextRenderGeneration();
  renderLoading(ctx.body, '正在加载结构化报告模板...');
  const templates = await listAdminReportTemplates();
  if (!ctx.isCurrent(generation, 'report-templates')) return;

  if (!selectedTemplateId || !templates.some((item) => item.id === selectedTemplateId)) {
    selectedTemplateId = templates[0]?.id ?? null;
  }

  const fragment = document.createDocumentFragment();
  const layout = document.createElement('div');
  layout.className = 'admin-templates-layout';

  const sidebar = document.createElement('div');
  sidebar.className = 'admin-templates-list';

  const listHeader = document.createElement('div');
  listHeader.className = 'admin-templates-list-head';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索模板名或部位...';
  searchInput.value = templateSearch;
  const modalityFilter = document.createElement('select');
  const modalities = Array.from(new Set(templates.map((t) => t.modality))).sort();
  modalityFilter.innerHTML = `<option value="">全部模态</option>${modalities
    .map((m) => `<option value="${m}">${m}</option>`)
    .join('')}`;
  modalityFilter.value = templateModalityFilter;

  const newBtn = actionButton(showCreateForm ? '取消新建' : '+ 新建模板', () => {
    showCreateForm = !showCreateForm;
    void renderReportTemplatesTab(ctx);
  }, 'primary');
  listHeader.append(searchInput, modalityFilter, newBtn);
  sidebar.append(listHeader);

  if (showCreateForm) {
    const createBox = document.createElement('form');
    createBox.className = 'admin-template-create-box';
    const nameInput = accountInput('模板名称', '例如：胸部 CT 平扫', 'text');
    const modSelect = document.createElement('select');
    for (const m of ['CT', 'MR', 'DX', 'CR', 'US', 'MG', 'XA', 'NM', 'OT']) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      modSelect.append(opt);
    }
    const bodyPartInput = accountInput('检查部位（可选）', '例如：CHEST', 'text');
    bodyPartInput.input.required = false;
    const submitNew = document.createElement('button');
    submitNew.type = 'submit';
    submitNew.className = 'command-button primary';
    submitNew.textContent = '生成空白模板草稿';
    createBox.append(nameInput.label, labelled('检查模态', modSelect), bodyPartInput.label, submitNew);
    createBox.addEventListener('submit', (event) => {
      event.preventDefault();
      void (async () => {
        try {
          ctx.clearError();
          const created = await createAdminReportTemplate({
            name: nameInput.input.value.trim(),
            modality: modSelect.value,
            bodyPart: bodyPartInput.input.value.trim() || null,
            structure: createBlankTemplateStructure(),
            source: {},
          });
          selectedTemplateId = created.id;
          showCreateForm = false;
          ctx.setDirty(false);
          ctx.showSuccess(`已创建模板草稿「${created.name}」`);
          await renderReportTemplatesTab(ctx);
        } catch (error) {
          ctx.showError(errorMessage(error));
        }
      })();
    });
    sidebar.append(createBox);
  }

  const listItems = document.createElement('div');
  listItems.className = 'admin-template-items';
  sidebar.append(listItems);

  const renderSidebarItems = () => {
    const q = templateSearch.trim().toLowerCase();
    const filtered = templates.filter((item) => {
      if (templateModalityFilter && item.modality !== templateModalityFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.body_part ?? '').toLowerCase().includes(q) ||
        item.modality.toLowerCase().includes(q)
      );
    });
    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty-hint';
      empty.textContent = '暂无符合条件的报告模板。';
      listItems.replaceChildren(empty);
      return;
    }
    const nodes: HTMLElement[] = [];
    for (const template of filtered) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'admin-template-item';
      if (template.id === selectedTemplateId) item.classList.add('active');
      const statusText = templateStatusLabel(template.status);
      item.innerHTML = `<strong>${template.name}</strong><span>${template.modality} · ${
        template.body_part || '通用'
      } · v${template.active_version ?? template.version} · ${statusText}</span>`;
      item.addEventListener('click', () => {
        if (template.id === selectedTemplateId) return;
        selectedTemplateId = template.id;
        ctx.setDirty(false);
        void renderReportTemplatesTab(ctx);
      });
      nodes.push(item);
    }
    listItems.replaceChildren(...nodes);
  };

  searchInput.addEventListener('input', () => {
    templateSearch = searchInput.value;
    renderSidebarItems();
  });
  modalityFilter.addEventListener('change', () => {
    templateModalityFilter = modalityFilter.value;
    renderSidebarItems();
  });
  renderSidebarItems();

  const editor = document.createElement('div');
  editor.className = 'admin-template-editor';
  const current: ReportTemplate | undefined = templates.find((item) => item.id === selectedTemplateId);
  if (!current) {
    const empty = document.createElement('p');
    empty.className = 'empty-hint';
    empty.textContent = '请选择左侧模板或点击「+ 新建模板」从空白结构开始配置。';
    editor.append(empty);
    layout.append(sidebar, editor);
    fragment.append(layout);
    ctx.body.replaceChildren(fragment);
    return;
  }

  let workingStructure: ReportTemplateStructure = cloneStructure(current.structure);
  const nameInput = accountInput('模板名称', '胸部 CT 平扫', 'text');
  nameInput.input.value = current.name;
  const bodyPartInput = accountInput('检查部位', 'CHEST', 'text');
  bodyPartInput.input.value = current.body_part ?? '';
  bodyPartInput.input.required = false;

  const metaRow = document.createElement('div');
  metaRow.className = 'admin-template-meta';
  metaRow.append(nameInput.label, bodyPartInput.label);

  const note = document.createElement('p');
  note.className = 'admin-template-status-note';
  const draftState = current.draft_exists ? '存在未发布草稿' : '无未发布草稿';
  note.textContent = `当前版本 v${current.active_version ?? current.version} · 状态：${templateStatusLabel(
    current.status,
  )} · ${draftState}（已发布模板修改需保存草稿后再发布）`;

  const jsonInput = document.createElement('textarea');
  jsonInput.id = 'admin-template-json';
  jsonInput.className = 'admin-template-json';
  jsonInput.spellcheck = false;

  const visualEditor = document.createElement('div');
  visualEditor.className = 'admin-template-visual';

  const syncJsonFromStructure = () => {
    jsonInput.value = JSON.stringify(workingStructure, null, 2);
  };

  const markDirty = () => {
    ctx.setDirty(true);
    syncJsonFromStructure();
  };

  const renderVisualBuilder = () => {
    const nodes: HTMLElement[] = [];

    const missingSections = (['findings', 'impression', 'recommendation'] as ReportSectionId[]).filter(
      (sid) => !workingStructure.sections.some((sec) => sec.id === sid),
    );
    if (missingSections.length > 0) {
      const addSectionBar = document.createElement('div');
      addSectionBar.className = 'admin-inline-actions';
      for (const sid of missingSections) {
        addSectionBar.append(
          actionButton(`+ 添加章节「${REPORT_SECTION_TITLES[sid]}」`, () => {
            workingStructure = addSectionToStructure(workingStructure, sid);
            markDirty();
            renderVisualBuilder();
          }),
        );
      }
      nodes.push(addSectionBar);
    }

    workingStructure.sections.forEach((section, sectionIndex) => {
      const secCard = document.createElement('section');
      secCard.className = 'admin-template-section-card';

      const secHead = document.createElement('div');
      secHead.className = 'admin-card-head';
      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.className = 'admin-inline-title-input';
      titleInput.value = section.title;
      titleInput.addEventListener('input', () => {
        section.title = titleInput.value;
        markDirty();
      });
      const secHeadLeft = document.createElement('div');
      secHeadLeft.className = 'admin-section-title-wrap';
      const secBadge = document.createElement('span');
      secBadge.className = 'admin-section-badge';
      secBadge.textContent = section.id;
      secHeadLeft.append(secBadge, titleInput);

      const secBtns = document.createElement('div');
      secBtns.className = 'admin-inline-actions';
      secBtns.append(
        actionButton('+ 文本字段', () => {
          section.fields.push(createDefaultField(workingStructure, section.id, 'text'));
          markDirty();
          renderVisualBuilder();
        }),
        actionButton('+ 选择字段', () => {
          section.fields.push(createDefaultField(workingStructure, section.id, 'choice'));
          markDirty();
          renderVisualBuilder();
        }),
        actionButton('+ 数值字段', () => {
          section.fields.push(createDefaultField(workingStructure, section.id, 'number'));
          markDirty();
          renderVisualBuilder();
        }),
      );
      if (workingStructure.sections.length > 1) {
        secBtns.append(
          actionButton('移除章节', () => {
            workingStructure.sections.splice(sectionIndex, 1);
            markDirty();
            renderVisualBuilder();
          }, 'danger'),
        );
      }
      secHead.append(secHeadLeft, secBtns);
      secCard.append(secHead);

      if (section.fields.length === 0) {
        const emptySec = document.createElement('p');
        emptySec.className = 'empty-hint';
        emptySec.textContent = '本章节暂无字段，可点击右上角按钮添加。';
        secCard.append(emptySec);
      } else {
        const fieldList = document.createElement('div');
        fieldList.className = 'admin-field-list';
        section.fields.forEach((field: TemplateField, fieldIndex: number) => {
          const fieldCard = document.createElement('div');
          fieldCard.className = 'admin-field-card';

          const topRow = document.createElement('div');
          topRow.className = 'admin-field-row';

          const idInput = document.createElement('input');
          idInput.type = 'text';
          idInput.className = 'admin-field-id';
          idInput.value = field.id;
          idInput.title = '字段唯一 ID';
          idInput.addEventListener('input', () => {
            field.id = idInput.value.trim();
            markDirty();
          });

          const labelInput = document.createElement('input');
          labelInput.type = 'text';
          labelInput.className = 'admin-field-label';
          labelInput.value = field.label;
          labelInput.placeholder = '字段显示名称';
          labelInput.addEventListener('input', () => {
            field.label = labelInput.value;
            markDirty();
          });

          const kindSelect = document.createElement('select');
          for (const [k, text] of [
            ['text', '文本'],
            ['choice', '单选'],
            ['number', '数值'],
          ] as const) {
            const opt = document.createElement('option');
            opt.value = k;
            opt.textContent = text;
            opt.selected = field.kind === k;
            kindSelect.append(opt);
          }
          kindSelect.addEventListener('change', () => {
            const nextKind = kindSelect.value as TemplateField['kind'];
            field.kind = nextKind;
            if (nextKind === 'choice' && (!field.options || field.options.length === 0)) {
              field.options = [
                { id: 'normal', label: '未见明显异常' },
                { id: 'abnormal', label: '存在异常', expands: true },
              ];
            }
            if (nextKind !== 'choice') delete field.options;
            if (nextKind === 'number' && field.unit === undefined) field.unit = 'mm';
            if (nextKind !== 'number') {
              delete field.unit;
              delete field.min;
              delete field.max;
            }
            markDirty();
            renderVisualBuilder();
          });

          const reqInput = document.createElement('input');
          reqInput.type = 'checkbox';
          reqInput.checked = Boolean(field.required);
          reqInput.addEventListener('change', () => {
            if (reqInput.checked) field.required = true;
            else delete field.required;
            markDirty();
          });
          const reqBox = checkboxLabel('必填', reqInput);

          const moveBtns = document.createElement('div');
          moveBtns.className = 'admin-inline-actions';
          if (fieldIndex > 0) {
            moveBtns.append(
              actionButton('↑', () => {
                const prev = section.fields[fieldIndex - 1];
                section.fields[fieldIndex - 1] = field;
                section.fields[fieldIndex] = prev;
                markDirty();
                renderVisualBuilder();
              }),
            );
          }
          if (fieldIndex < section.fields.length - 1) {
            moveBtns.append(
              actionButton('↓', () => {
                const next = section.fields[fieldIndex + 1];
                section.fields[fieldIndex + 1] = field;
                section.fields[fieldIndex] = next;
                markDirty();
                renderVisualBuilder();
              }),
            );
          }
          moveBtns.append(
            actionButton('删除', () => {
              section.fields.splice(fieldIndex, 1);
              markDirty();
              renderVisualBuilder();
            }, 'danger'),
          );

          topRow.append(idInput, labelInput, kindSelect, reqBox, moveBtns);
          fieldCard.append(topRow);

          if (field.kind === 'number') {
            const numRow = document.createElement('div');
            numRow.className = 'admin-field-subrow';
            const unitInput = document.createElement('input');
            unitInput.type = 'text';
            unitInput.placeholder = '单位（如 mm）';
            unitInput.value = field.unit ?? '';
            unitInput.addEventListener('input', () => {
              field.unit = unitInput.value.trim() || undefined;
              markDirty();
            });
            const minInput = document.createElement('input');
            minInput.type = 'number';
            minInput.placeholder = '最小值';
            minInput.value = field.min != null ? String(field.min) : '';
            minInput.addEventListener('input', () => {
              field.min = minInput.value === '' ? undefined : Number(minInput.value);
              markDirty();
            });
            const maxInput = document.createElement('input');
            maxInput.type = 'number';
            maxInput.placeholder = '最大值';
            maxInput.value = field.max != null ? String(field.max) : '';
            maxInput.addEventListener('input', () => {
              field.max = maxInput.value === '' ? undefined : Number(maxInput.value);
              markDirty();
            });
            numRow.append(labelled('单位', unitInput), labelled('下限', minInput), labelled('上限', maxInput));
            fieldCard.append(numRow);
          }

          if (field.kind === 'choice') {
            const optsWrap = document.createElement('div');
            optsWrap.className = 'admin-choice-options';
            const options = field.options ?? [];
            options.forEach((opt, optIndex) => {
              const optRow = document.createElement('div');
              optRow.className = 'admin-choice-option-row';
              const oid = document.createElement('input');
              oid.type = 'text';
              oid.value = opt.id;
              oid.placeholder = '选项 ID';
              oid.addEventListener('input', () => {
                opt.id = oid.value.trim();
                markDirty();
              });
              const olabel = document.createElement('input');
              olabel.type = 'text';
              olabel.value = opt.label;
              olabel.placeholder = '选项显示文案';
              olabel.addEventListener('input', () => {
                opt.label = olabel.value;
                markDirty();
              });
              const expInput = document.createElement('input');
              expInput.type = 'checkbox';
              expInput.checked = Boolean(opt.expands);
              expInput.addEventListener('change', () => {
                if (expInput.checked) opt.expands = true;
                else delete opt.expands;
                markDirty();
              });
              const expBox = checkboxLabel('展开说明', expInput);
              const delOpt = actionButton('删', () => {
                options.splice(optIndex, 1);
                markDirty();
                renderVisualBuilder();
              }, 'danger');
              optRow.append(oid, olabel, expBox, delOpt);
              optsWrap.append(optRow);
            });
            optsWrap.append(
              actionButton('+ 添加选项', () => {
                if (!field.options) field.options = [];
                field.options.push({ id: `opt_${field.options.length + 1}`, label: '新选项' });
                markDirty();
                renderVisualBuilder();
              }),
            );
            fieldCard.append(optsWrap);
          }

          fieldList.append(fieldCard);
        });
        secCard.append(fieldList);
      }

      nodes.push(secCard);
    });

    visualEditor.replaceChildren(...nodes);
  };

  syncJsonFromStructure();
  renderVisualBuilder();

  nameInput.input.addEventListener('input', () => ctx.setDirty(true));
  bodyPartInput.input.addEventListener('input', () => ctx.setDirty(true));

  const jsonDetails = document.createElement('details');
  jsonDetails.className = 'admin-collapsible';
  const jsonSummary = document.createElement('summary');
  jsonSummary.textContent = '高级视图：原始结构 JSON（双向同步，支持粘贴整套结构）';
  const applyJsonBtn = actionButton('从 JSON 同步回可视化画布', () => {
    try {
      ctx.clearError();
      const parsed = validateTemplateStructure(JSON.parse(jsonInput.value));
      workingStructure = cloneStructure(parsed);
      renderVisualBuilder();
      ctx.setDirty(true);
      ctx.showSuccess('已将 JSON 结构同步至可视化编辑器');
    } catch (error) {
      ctx.showError(`模板结构无效: ${errorMessage(error)}`);
    }
  });
  jsonInput.addEventListener('input', () => ctx.setDirty(true));
  jsonDetails.append(jsonSummary, jsonInput, applyJsonBtn);

  const versionsContainer = document.createElement('div');
  versionsContainer.className = 'admin-template-versions';

  const actions = document.createElement('div');
  actions.className = 'admin-template-actions';

  const saveDraft = actionButton('保存草稿', () => {
    void (async () => {
      try {
        ctx.clearError();
        const structure = jsonDetails.open
          ? validateTemplateStructure(JSON.parse(jsonInput.value))
          : validateTemplateStructure(workingStructure);
        workingStructure = cloneStructure(structure);
        await saveAdminReportTemplate({
          templateId: current.id,
          name: nameInput.input.value.trim(),
          bodyPart: bodyPartInput.input.value.trim() || null,
          structure,
          source: current.source ?? {},
        });
        ctx.setDirty(false);
        ctx.showSuccess(`已保存模板「${nameInput.input.value.trim()}」草稿`);
        await renderReportTemplatesTab(ctx);
      } catch (error) {
        ctx.showError(`保存草稿失败: ${errorMessage(error)}`);
      }
    })();
  }, 'primary');
  saveDraft.id = 'admin-template-save-draft';

  const publish = actionButton('发布模板', () => {
    void (async () => {
      try {
        ctx.clearError();
        await publishAdminReportTemplate(current.id);
        ctx.setDirty(false);
        ctx.showSuccess(`已发布模板「${current.name}」`);
        await renderReportTemplatesTab(ctx);
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  }, 'primary');
  publish.id = 'admin-template-publish';

  const archive = actionButton('归档模板', () => {
    if (!window.confirm(`确认归档模板「${current.name}」？归档后新报告将不再选用此模板。`)) {
      return;
    }
    void (async () => {
      try {
        ctx.clearError();
        await archiveAdminReportTemplate(current.id);
        ctx.setDirty(false);
        ctx.showSuccess(`已归档模板「${current.name}」`);
        await renderReportTemplatesTab(ctx);
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  }, 'danger');
  archive.id = 'admin-template-archive';

  const versions = actionButton('版本历史', () => {
    void (async () => {
      try {
        ctx.clearError();
        const history = await listAdminReportTemplateVersions(current.id);
        versionsContainer.replaceChildren(
          ...history.map((version) => {
            const row = document.createElement('div');
            row.className = 'admin-template-version-row';
            row.innerHTML = `<strong>v${version.version} · ${version.name}</strong><span>${formatDateTime(
              version.created_at,
            )}</span>`;
            return row;
          }),
        );
      } catch (error) {
        ctx.showError(errorMessage(error));
      }
    })();
  });
  versions.id = 'admin-template-versions';

  actions.append(saveDraft, publish, archive, versions);
  editor.append(metaRow, note, visualEditor, jsonDetails, actions, versionsContainer);
  layout.append(sidebar, editor);
  fragment.append(layout);
  ctx.body.replaceChildren(fragment);
}
