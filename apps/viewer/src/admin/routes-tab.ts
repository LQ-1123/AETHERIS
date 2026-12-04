import {
  approveRouteDestination,
  deleteRouteDestination,
  deleteRouteRule,
  getLocalDicomNode,
  listRouteDeliveries,
  listRouteDestinations,
  listRouteRules,
  replayRouteDelivery,
  saveRouteDestination,
  saveRouteRule,
  testRouteDestination,
} from '../api';
import type { RouterPanel } from '../router-panel';
import type {
  DicomDevice,
  LocalDicomNode,
  RouteDelivery,
  RouteDestination,
  RouteDestinationInput,
  RouteRule,
  RouteRuleInput,
} from '../types';
import {
  actionButton,
  checkboxLabel,
  deviceOptions,
  element,
  errorMessage,
  labelled,
  type AdminTabContext,
} from './context';
import { formatDateTime } from './helpers';

export type RouteSubTab = 'destinations' | 'topology' | 'rules' | 'deliveries';

export class RoutesTab {
  private subTab: RouteSubTab = 'destinations';
  private routeDestinations: RouteDestination[] = [];
  private routeRules: RouteRule[] = [];
  private routeDeliveries: RouteDelivery[] = [];
  private localDicomNode: LocalDicomNode | null = null;
  private destinationEditorId: string | null = null;
  private ruleEditorId: string | null = null;
  private deliveryStatusFilter = '';

  constructor(private readonly routerPanel: RouterPanel) {}

  deactivate(): void {
    this.routerPanel.deactivate();
    element('dicom-router-panel').hidden = true;
  }

  async render(ctx: AdminTabContext): Promise<void> {
    const requested = ctx.consumeSubTab();
    if (requested === 'destinations' || requested === 'topology' || requested === 'rules' || requested === 'deliveries') {
      this.subTab = requested;
    }
    this.routerPanel.deactivate();
    element('dicom-router-panel').hidden = this.subTab !== 'topology';

    const generation = ctx.nextRenderGeneration();
    const fragment = document.createDocumentFragment();
    const subtabs = document.createElement('div');
    subtabs.className = 'admin-subtabs';
    subtabs.setAttribute('role', 'tablist');

    const addTab = (id: RouteSubTab, label: string) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `admin-subtab${this.subTab === id ? ' active' : ''}`;
      btn.textContent = label;
      btn.addEventListener('click', () => {
        this.subTab = id;
        void this.render(ctx);
      });
      subtabs.append(btn);
    };
    addTab('destinations', '目的地配置');
    addTab('topology', '在线拓扑监控');
    addTab('rules', '自动转发规则');
    addTab('deliveries', '投递记录与重放');
    fragment.append(subtabs);

    if (this.subTab === 'topology') {
      const note = document.createElement('p');
      note.className = 'admin-section-note';
      note.textContent = '每 5 秒自动巡检所有已批准且启用目的地的连通性与延迟；待批准目的地请在「目的地配置」中统一批准。';
      fragment.append(note);
      ctx.body.replaceChildren(fragment);
      element('dicom-router-panel').hidden = false;
      void this.routerPanel.activate().catch((err) => ctx.showError(errorMessage(err)));
      return;
    }

    if (this.subTab === 'destinations') {
      const [devices, destResult, nodeResult] = await Promise.allSettled([
        ctx.getDevices(),
        listRouteDestinations(),
        getLocalDicomNode(),
      ]);
      if (!ctx.isCurrent(generation, 'routes')) return;
      if (destResult.status === 'rejected') {
        ctx.showError(errorMessage(destResult.reason));
        return;
      }
      this.routeDestinations = destResult.value;
      this.localDicomNode = nodeResult.status === 'fulfilled' ? nodeResult.value : null;
      const deviceList = devices.status === 'fulfilled' ? devices.value : [];
      this.renderDestinations(ctx, fragment, deviceList, nodeResult.status === 'rejected');
    } else if (this.subTab === 'rules') {
      const [destinations, rules] = await Promise.all([listRouteDestinations(), listRouteRules()]);
      if (!ctx.isCurrent(generation, 'routes')) return;
      this.routeDestinations = destinations;
      this.routeRules = rules;
      this.renderRules(ctx, fragment);
    } else {
      this.routeDeliveries = await listRouteDeliveries();
      if (!ctx.isCurrent(generation, 'routes')) return;
      this.renderDeliveries(ctx, fragment);
    }
    ctx.body.replaceChildren(fragment);
  }

  private renderDestinations(
    ctx: AdminTabContext,
    fragment: DocumentFragment,
    devices: DicomDevice[],
    nodeFailed: boolean,
  ): void {
    const note = document.createElement('p');
    note.className = 'admin-section-note';
    note.textContent = '配置 DIMSE / STOW-RS 出站目标；关联已批准设备可自动复用远端 IP 与 Called AE，纯外部目标可保持不关联。'
      + (nodeFailed ? ' 当前未读取到本机 DIMSE 节点，Calling AE 请手工确认。' : '');
    fragment.append(note);
    fragment.append(this.buildDestinationEditor(ctx, devices));

    const list = document.createElement('div');
    list.className = 'admin-list';
    if (!this.routeDestinations.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无 Router 目的地。请从上方表单创建。';
      list.append(empty);
    }
    for (const destination of this.routeDestinations) {
      const row = document.createElement('div');
      row.className = 'admin-row admin-route-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = destination.name;
      const endpoint = destination.protocol === 'dimse'
        ? `${destination.host ?? '--'}:${destination.port ?? '--'}`
        : destination.stow_url ?? '--';
      const meta = document.createElement('span');
      meta.textContent = [
        destination.protocol.toUpperCase(),
        endpoint,
        destination.device_name ? `关联设备：${destination.device_name}` : '未关联设备',
        destination.approval_status === 'approved' ? '已批准' : '待批准',
        destination.status === 'online' ? `在线${destination.last_latency_ms != null ? ` (${destination.last_latency_ms} ms)` : ''}` : destination.status === 'offline' ? '离线' : '未检测',
      ].join(' · ');
      info.append(title, meta);

      const controls = document.createElement('div');
      controls.className = 'admin-row-actions';
      const linkedInactive = destination.device_status && destination.device_status !== 'active';
      const status = document.createElement('span');
      status.className = 'admin-status';
      status.dataset.status = linkedInactive ? 'disabled' : destination.approval_status === 'approved' ? 'active' : 'pending';
      status.textContent = linkedInactive
        ? `关联设备${destination.device_status === 'pending' ? '待批准' : '已禁用'}`
        : destination.approval_status === 'approved'
          ? (destination.enabled ? '已批准' : '已停用')
          : '待批准';

      const edit = actionButton('编辑', () => {
        this.destinationEditorId = destination.id;
        void this.render(ctx).then(() => {
          const editor = ctx.body.querySelector<HTMLElement>('.admin-route-editor');
          editor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          editor?.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
        });
      });
      const test = actionButton('检查', () => void this.testRoute(ctx, destination));
      test.disabled = destination.approval_status !== 'approved';
      controls.append(status, edit, test);
      if (destination.approval_status !== 'approved') {
        controls.append(actionButton('批准', () => void this.approveRoute(ctx, destination), 'primary'));
      }
      controls.append(actionButton('删除', () => void this.removeRoute(ctx, destination), 'danger'));
      row.append(info, controls);
      list.append(row);
    }
    fragment.append(list);
  }

  private buildDestinationEditor(ctx: AdminTabContext, devices: DicomDevice[]): HTMLElement {
    const destination = this.routeDestinations.find((entry) => entry.id === this.destinationEditorId);
    const section = document.createElement('section');
    section.className = 'admin-route-editor';
    const heading = document.createElement('div');
    heading.className = 'admin-panel-heading';
    const title = document.createElement('h3');
    title.textContent = destination ? `编辑目的地：${destination.name}` : '新建 Router 目的地';
    const hint = document.createElement('span');
    hint.className = 'admin-editor-hint';
    hint.textContent = '选择已批准设备可自动带出远端 IP 和 Called AE。';
    heading.append(title, hint);
    section.append(heading);

    const form = document.createElement('form');
    form.className = 'admin-route-form';
    const name = document.createElement('input');
    name.name = 'name';
    name.required = true;
    name.maxLength = 100;
    name.placeholder = '例如：院内归档';
    name.value = destination?.name ?? '';

    const protocol = document.createElement('select');
    protocol.name = 'protocol';
    for (const [value, label] of [['dimse', 'DIMSE'], ['stow', 'STOW-RS']] as const) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      protocol.append(opt);
    }
    protocol.value = destination?.protocol ?? 'dimse';

    const selectedDevice = destination?.device_id ? devices.find((d) => d.id === destination.device_id) : undefined;
    const device = deviceOptions(devices, destination?.device_id ?? null, '不关联设备');
    device.setAttribute('name', 'device_id');

    const host = document.createElement('input');
    host.name = 'host';
    host.placeholder = '例如：10.0.0.42';
    host.value = destination?.host ?? selectedDevice?.source_ip ?? '';
    const port = document.createElement('input');
    port.name = 'port';
    port.type = 'number';
    port.min = '1';
    port.max = '65535';
    port.placeholder = '11112';
    port.value = destination?.port != null ? String(destination.port) : '11112';
    const called = document.createElement('input');
    called.name = 'called_ae_title';
    called.maxLength = 16;
    called.placeholder = '远端 Called AE';
    called.value = destination?.called_ae_title ?? selectedDevice?.calling_ae_title ?? '';
    const calling = document.createElement('input');
    calling.name = 'calling_ae_title';
    calling.maxLength = 16;
    calling.placeholder = '本机 Calling AE';
    calling.value = destination?.calling_ae_title ?? this.localDicomNode?.ae_title ?? 'REMOTE_PACS';
    const stowUrl = document.createElement('input');
    stowUrl.name = 'stow_url';
    stowUrl.type = 'url';
    stowUrl.placeholder = 'https://pacs.example/dicom-web/studies';
    stowUrl.value = destination?.stow_url ?? '';
    const token = document.createElement('input');
    token.name = 'auth_token';
    token.type = 'password';
    token.placeholder = destination?.has_auth_token ? '已保存，留空保持不变' : 'Bearer Token（可选）';
    const caPem = document.createElement('textarea');
    caPem.name = 'ca_pem';
    caPem.rows = 2;
    caPem.placeholder = destination?.has_ca_certificate ? '已保存，留空保持不变' : 'CA PEM（可选）';
    const enabled = document.createElement('input');
    enabled.name = 'enabled';
    enabled.type = 'checkbox';
    enabled.checked = destination?.enabled ?? true;
    const tls = document.createElement('input');
    tls.name = 'use_tls';
    tls.type = 'checkbox';
    tls.checked = destination?.use_tls ?? false;

    const dimseFields = document.createElement('div');
    dimseFields.className = 'admin-route-dimse-fields';
    dimseFields.append(
      labelled('Host', host),
      labelled('端口', port),
      labelled('Called AE', called),
      labelled('Calling AE', calling),
      checkboxLabel('TLS', tls),
    );
    const stowFields = document.createElement('div');
    stowFields.className = 'admin-route-stow-fields';
    stowFields.append(labelled('STOW URL', stowUrl), labelled('认证令牌', token), labelled('CA 证书', caPem));
    form.append(
      labelled('名称', name),
      labelled('协议', protocol),
      labelled('关联设备', device),
      dimseFields,
      stowFields,
      checkboxLabel('启用', enabled),
    );

    const actions = document.createElement('footer');
    actions.className = 'dialog-actions';
    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'command-button primary';
    save.textContent = destination ? '保存目的地' : '创建目的地';
    actions.append(save);
    if (destination) {
      actions.append(actionButton('取消编辑', () => {
        this.destinationEditorId = null;
        void this.render(ctx);
      }));
    }
    form.append(actions);

    const updateProtocolFields = () => {
      const dimse = protocol.value === 'dimse';
      dimseFields.hidden = !dimse;
      stowFields.hidden = dimse;
      host.required = dimse;
      port.required = dimse;
      called.required = dimse;
      calling.required = dimse;
      stowUrl.required = !dimse;
      tls.disabled = !dimse;
    };
    protocol.addEventListener('change', updateProtocolFields);
    device.addEventListener('change', () => {
      const selected = devices.find((entry) => entry.id === device.value && entry.status === 'active');
      if (!selected || protocol.value !== 'dimse') return;
      host.value = selected.source_ip;
      called.value = selected.calling_ae_title;
      if (!name.value.trim()) name.value = `${selected.name} 目的地`;
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const dimse = protocol.value === 'dimse';
      const input: RouteDestinationInput = {
        name: name.value.trim(),
        device_id: device.value || null,
        protocol: dimse ? 'dimse' : 'stow',
        enabled: enabled.checked,
        host: dimse ? host.value.trim() : undefined,
        port: dimse && port.value ? Number(port.value) : undefined,
        called_ae_title: dimse ? called.value.trim() : undefined,
        calling_ae_title: dimse ? calling.value.trim() : undefined,
        use_tls: dimse && tls.checked,
        stow_url: dimse ? undefined : stowUrl.value.trim(),
        auth_token: token.value.trim() || undefined,
        ca_pem: caPem.value.trim() || undefined,
      };
      void this.saveDestination(ctx, input, destination?.id);
    });
    updateProtocolFields();
    section.append(form);
    return section;
  }

  private renderRules(ctx: AdminTabContext, fragment: DocumentFragment): void {
    const editing = this.ruleEditorId ? this.routeRules.find((r) => r.id === this.ruleEditorId) ?? null : null;
    if (this.ruleEditorId && !editing) this.ruleEditorId = null;

    const note = document.createElement('p');
    note.className = 'admin-section-note';
    note.textContent = '影像入库时按优先级匹配已启用的自动转发规则，匹配成功将自动加入出站投递队列。';
    fragment.append(note);

    const approvedDest = this.routeDestinations.filter((d) => d.approval_status === 'approved');
    const editor = document.createElement('section');
    editor.className = 'admin-route-editor';
    const heading = document.createElement('div');
    heading.className = 'admin-panel-heading';
    const title = document.createElement('h3');
    title.textContent = editing ? `编辑规则：${editing.name}` : '新建自动转发规则';
    heading.append(title);
    editor.append(heading);

    const form = document.createElement('form');
    form.className = 'admin-route-form';
    const nameInput = document.createElement('input');
    nameInput.required = true;
    nameInput.maxLength = 100;
    nameInput.placeholder = '如：胸部 CT 自动送 AI';
    nameInput.value = editing?.name ?? '';

    const destSelect = document.createElement('select');
    destSelect.required = true;
    for (const dest of approvedDest) {
      const opt = document.createElement('option');
      opt.value = dest.id;
      opt.textContent = `${dest.name} (${dest.protocol.toUpperCase()})`;
      opt.selected = dest.id === editing?.destination_id;
      destSelect.append(opt);
    }
    if (!approvedDest.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '请先批准至少一个目的地';
      destSelect.append(opt);
      destSelect.disabled = true;
    }

    const priorityInput = document.createElement('input');
    priorityInput.type = 'number';
    priorityInput.required = true;
    priorityInput.value = String(editing?.priority ?? 100);
    const aeInput = document.createElement('input');
    aeInput.placeholder = '可选，如 CTROOM1';
    aeInput.value = editing?.source_ae_title ?? '';
    const modInput = document.createElement('input');
    modInput.placeholder = '可选，如 CT';
    modInput.value = editing?.modality ?? '';
    const bodyInput = document.createElement('input');
    bodyInput.placeholder = '可选，如 CHEST';
    bodyInput.value = editing?.body_part_examined ?? '';
    const studyDescInput = document.createElement('input');
    studyDescInput.placeholder = '可选，支持包含匹配';
    studyDescInput.value = editing?.study_description ?? '';
    const seriesDescInput = document.createElement('input');
    seriesDescInput.placeholder = '可选';
    seriesDescInput.value = editing?.series_description ?? '';
    const tagsInput = document.createElement('textarea');
    tagsInput.rows = 2;
    tagsInput.spellcheck = false;
    tagsInput.value = JSON.stringify(editing?.tag_matches ?? {}, null, 2);
    const enabledCheck = document.createElement('input');
    enabledCheck.type = 'checkbox';
    enabledCheck.checked = editing?.enabled ?? true;

    form.append(
      labelled('规则名称', nameInput),
      labelled('目标目的地', destSelect),
      labelled('优先级', priorityInput),
      labelled('来源 AE Title', aeInput),
      labelled('模态', modInput),
      labelled('检查部位', bodyInput),
      labelled('检查描述包含', studyDescInput),
      labelled('序列描述包含', seriesDescInput),
      labelled('DICOM Tag 条件 (JSON)', tagsInput),
      checkboxLabel('启用规则', enabledCheck),
    );
    const actions = document.createElement('footer');
    actions.className = 'dialog-actions';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'command-button primary';
    saveBtn.textContent = editing ? '保存规则' : '创建规则';
    saveBtn.disabled = !approvedDest.length;
    actions.append(saveBtn);
    if (editing) {
      actions.append(actionButton('取消编辑', () => {
        this.ruleEditorId = null;
        void this.render(ctx);
      }));
    }
    form.append(actions);

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      let tagMatches: Record<string, unknown>;
      try {
        const parsed = JSON.parse(tagsInput.value || '{}') as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Tag 条件必须是 JSON 对象');
        }
        tagMatches = parsed as Record<string, unknown>;
      } catch (error) {
        ctx.showError(errorMessage(error));
        return;
      }
      const input: RouteRuleInput = {
        destination_id: destSelect.value,
        name: nameInput.value.trim(),
        priority: Number(priorityInput.value) || 100,
        enabled: enabledCheck.checked,
        source_ae_title: aeInput.value.trim() || undefined,
        modality: modInput.value.trim() || undefined,
        body_part_examined: bodyInput.value.trim() || undefined,
        study_description: studyDescInput.value.trim() || undefined,
        series_description: seriesDescInput.value.trim() || undefined,
        tag_matches: tagMatches,
      };
      void (async () => {
        try {
          await saveRouteRule(input, editing?.id);
          this.ruleEditorId = null;
          ctx.showSuccess('自动转发规则已保存。');
          await this.render(ctx);
        } catch (error) {
          ctx.showError(errorMessage(error));
        }
      })();
    });
    editor.append(form);
    fragment.append(editor);

    const list = document.createElement('div');
    list.className = 'admin-list';
    if (!this.routeRules.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无自动转发规则。';
      list.append(empty);
    }
    for (const rule of this.routeRules) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const titleEl = document.createElement('strong');
      titleEl.textContent = `${rule.name} → ${rule.destination_name}`;
      const conds = [
        `优先级 ${rule.priority}`,
        rule.source_ae_title ? `AE=${rule.source_ae_title}` : null,
        rule.modality ? `模态=${rule.modality}` : null,
        rule.body_part_examined ? `部位=${rule.body_part_examined}` : null,
      ].filter(Boolean).join(' · ');
      const metaEl = document.createElement('span');
      metaEl.textContent = conds || '匹配全部入库影像';
      info.append(titleEl, metaEl);

      const statusEl = document.createElement('span');
      statusEl.className = 'admin-status';
      statusEl.dataset.status = rule.enabled ? 'active' : 'disabled';
      statusEl.textContent = rule.enabled ? '已启用' : '已停用';

      const rowActions = document.createElement('div');
      rowActions.className = 'admin-row-actions';
      rowActions.append(
        actionButton('编辑', () => {
          this.ruleEditorId = rule.id;
          void this.render(ctx);
        }),
        actionButton('删除', () => void (async () => {
          if (!window.confirm(`确认删除转发规则「${rule.name}」？`)) return;
          try {
            await deleteRouteRule(rule.id);
            ctx.showSuccess(`规则「${rule.name}」已删除。`);
            await this.render(ctx);
          } catch (error) {
            ctx.showError(errorMessage(error));
          }
        })(), 'danger'),
      );
      row.append(info, statusEl, rowActions);
      list.append(row);
    }
    fragment.append(list);
  }

  private renderDeliveries(ctx: AdminTabContext, fragment: DocumentFragment): void {
    const toolbar = document.createElement('div');
    toolbar.className = 'admin-toolbar';
    const filter = document.createElement('select');
    filter.setAttribute('aria-label', '投递状态筛选');
    for (const [val, label] of [
      ['', '全部投递状态'],
      ['dead_letter', '死信 / 失败'],
      ['queued', '排队中'],
      ['running', '发送中'],
      ['succeeded', '已成功'],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      opt.selected = this.deliveryStatusFilter === val;
      filter.append(opt);
    }
    toolbar.append(filter);
    fragment.append(toolbar);

    const list = document.createElement('div');
    list.className = 'admin-list';
    fragment.append(list);

    const statusLabel: Record<RouteDelivery['status'], string> = {
      queued: '排队中',
      running: '发送中',
      succeeded: '已成功',
      dead_letter: '失败死信',
    };

    const paint = () => {
      list.replaceChildren();
      const filtered = this.deliveryStatusFilter
        ? this.routeDeliveries.filter((d) => d.status === this.deliveryStatusFilter)
        : this.routeDeliveries;
      if (!filtered.length) {
        const empty = document.createElement('p');
        empty.className = 'admin-empty';
        empty.textContent = '当前筛选下没有投递记录。';
        list.append(empty);
        return;
      }
      for (const item of filtered) {
        const row = document.createElement('div');
        row.className = 'admin-row';
        const info = document.createElement('div');
        info.className = 'admin-row-info';
        const titleEl = document.createElement('strong');
        titleEl.textContent = `${item.destination_name} · ${item.sop_instance_uid}`;
        const metaEl = document.createElement('span');
        metaEl.textContent = [
          `尝试 ${item.attempts} 次`,
          formatDateTime(item.updated_at),
          item.last_error ? `错误：${item.last_error}` : null,
        ].filter(Boolean).join(' · ');
        info.append(titleEl, metaEl);

        const badge = document.createElement('span');
        badge.className = 'admin-status';
        badge.dataset.status = item.status === 'succeeded' ? 'active' : item.status === 'dead_letter' ? 'disabled' : 'pending';
        badge.textContent = statusLabel[item.status] ?? item.status;

        const rowActions = document.createElement('div');
        rowActions.className = 'admin-row-actions';
        if (item.status === 'dead_letter') {
          rowActions.append(actionButton('重放', () => void (async () => {
            try {
              await replayRouteDelivery(item.id);
              ctx.showSuccess('已重新入队投递。');
              await this.render(ctx);
            } catch (error) {
              ctx.showError(errorMessage(error));
            }
          })(), 'primary'));
        }
        row.append(info, badge, rowActions);
        list.append(row);
      }
    };
    filter.addEventListener('change', () => {
      this.deliveryStatusFilter = filter.value;
      paint();
    });
    paint();
  }

  private async saveDestination(ctx: AdminTabContext, input: RouteDestinationInput, id?: string): Promise<void> {
    try {
      const dest = await saveRouteDestination(input, id);
      this.destinationEditorId = null;
      ctx.showSuccess(id ? `目的地「${dest.name}」已保存。` : `目的地「${dest.name}」已创建，等待批准。`);
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async approveRoute(ctx: AdminTabContext, destination: RouteDestination): Promise<void> {
    try {
      await approveRouteDestination(destination.id);
      ctx.showSuccess(`目的地「${destination.name}」已批准。`);
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async testRoute(ctx: AdminTabContext, destination: RouteDestination): Promise<void> {
    try {
      const result = await testRouteDestination(destination.id);
      ctx.showSuccess(`目的地「${destination.name}」检查完成：${result.status === 'online' ? '在线' : '离线'}。`);
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async removeRoute(ctx: AdminTabContext, destination: RouteDestination): Promise<void> {
    if (!window.confirm(`确认删除 Router 目的地「${destination.name}」？关联规则和投递记录可能受到影响。`)) return;
    try {
      await deleteRouteDestination(destination.id);
      ctx.showSuccess(`目的地「${destination.name}」已删除。`);
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }
}
