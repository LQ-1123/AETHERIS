import {
  adoptObservedDicomPeer,
  approveDevice,
  deleteDevice,
  listDevices,
  listObservedDicomPeers,
  registerDevice,
  setDeviceStatus,
  updateDevice,
} from '../api';
import type { DicomDevice, ObservedDicomPeer } from '../types';
import { actionButton, errorMessage, labelled, type AdminTabContext } from './context';

type DeviceSubTab = 'registry' | 'peers';

export class DevicesTab {
  private subTab: DeviceSubTab = 'registry';
  private searchQuery = '';
  private statusFilter = '';
  private editingId: string | null = null;
  private observedPeers: ObservedDicomPeer[] = [];

  async render(ctx: AdminTabContext): Promise<void> {
    const requestedSub = ctx.consumeSubTab();
    if (requestedSub === 'peers' || requestedSub === 'registry') {
      this.subTab = requestedSub;
    }
    const generation = ctx.nextRenderGeneration();
    const [devices, peers] = await Promise.all([
      ctx.getDevices(),
      listObservedDicomPeers().catch(() => [] as ObservedDicomPeer[]),
    ]);
    this.observedPeers = peers;
    if (!ctx.isCurrent(generation, 'devices')) return;

    const unadoptedCount = peers.filter(
      (peer) => !devices.some((d) => d.calling_ae_title === peer.calling_ae_title && d.source_ip === peer.remote_host),
    ).length;

    const fragment = document.createDocumentFragment();
    const subtabs = document.createElement('div');
    subtabs.className = 'admin-subtabs';
    subtabs.setAttribute('role', 'tablist');
    const makeSubtab = (id: DeviceSubTab, label: string) => {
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
    makeSubtab('registry', `设备台账（${devices.length}）`);
    makeSubtab('peers', unadoptedCount > 0 ? `观测对端采纳（${unadoptedCount} 新发现）` : `观测对端采纳（${peers.length}）`);
    fragment.append(subtabs);

    if (this.subTab === 'peers') {
      this.renderPeersSection(ctx, fragment, devices);
    } else {
      this.renderRegistrySection(ctx, fragment, devices);
    }
    ctx.body.replaceChildren(fragment);
  }

  private renderRegistrySection(ctx: AdminTabContext, fragment: DocumentFragment, devices: DicomDevice[]): void {
    const editing = this.editingId ? devices.find((d) => d.id === this.editingId) ?? null : null;
    if (this.editingId && !editing) this.editingId = null;

    const formPanel = document.createElement('section');
    formPanel.className = 'admin-editor-card';
    const heading = document.createElement('div');
    heading.className = 'admin-panel-heading';
    const headingTitle = document.createElement('h3');
    headingTitle.textContent = editing ? `编辑设备：${editing.name}` : '注册新设备';
    const headingHint = document.createElement('span');
    headingHint.className = 'admin-editor-hint';
    headingHint.textContent = editing && editing.status !== 'pending'
      ? '已批准或已禁用设备锁定 AE Title，防止历史序列来源链断裂。'
      : '新注册设备默认处于“待批准”状态，批准后方可接收或授权影像。';
    heading.append(headingTitle, headingHint);
    formPanel.append(heading);

    const form = document.createElement('form');
    form.className = 'admin-device-form';
    const nameInput = document.createElement('input');
    nameInput.id = 'device-name';
    nameInput.type = 'text';
    nameInput.required = true;
    nameInput.placeholder = '如：CT 室西门子';
    nameInput.value = editing?.name ?? '';

    const aeInput = document.createElement('input');
    aeInput.id = 'device-ae';
    aeInput.type = 'text';
    aeInput.required = true;
    aeInput.maxLength = 16;
    aeInput.placeholder = '如：CTROOM1';
    aeInput.value = editing?.calling_ae_title ?? '';
    aeInput.disabled = Boolean(editing && editing.status !== 'pending');

    const ipInput = document.createElement('input');
    ipInput.id = 'device-ip';
    ipInput.type = 'text';
    ipInput.required = true;
    ipInput.placeholder = '如：192.168.1.50';
    ipInput.value = editing?.source_ip ?? '';

    const modalityInput = document.createElement('input');
    modalityInput.id = 'device-modality';
    modalityInput.type = 'text';
    modalityInput.placeholder = 'CT / MR / DR';
    modalityInput.value = editing?.modality_hint ?? '';

    const formActions = document.createElement('div');
    formActions.className = 'admin-form-actions';
    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'command-button primary';
    submitBtn.textContent = editing ? '保存修改' : '注册设备';
    formActions.append(submitBtn);
    if (editing) {
      formActions.append(actionButton('取消编辑', () => {
        this.editingId = null;
        void this.render(ctx);
      }));
    }

    form.append(
      labelled('名称', nameInput),
      labelled('AE Title', aeInput),
      labelled('来源 IP', ipInput),
      labelled('模态提示（可选）', modalityInput),
      formActions,
    );

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitDeviceForm(ctx, editing, {
        name: nameInput.value.trim(),
        ae: aeInput.value.trim(),
        ip: ipInput.value.trim(),
        modality: modalityInput.value.trim() || null,
      });
    });
    formPanel.append(form);
    fragment.append(formPanel);

    const toolbar = document.createElement('div');
    toolbar.className = 'admin-toolbar';
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = '搜索设备名称、AE Title 或 IP...';
    search.value = this.searchQuery;
    search.setAttribute('aria-label', '搜索设备');
    const statusSel = document.createElement('select');
    statusSel.setAttribute('aria-label', '按设备状态筛选');
    for (const [val, text] of [['', '全部状态'], ['pending', '待批准'], ['active', '已启用'], ['disabled', '已禁用']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      opt.selected = this.statusFilter === val;
      statusSel.append(opt);
    }
    toolbar.append(search, statusSel);
    fragment.append(toolbar);

    const list = document.createElement('div');
    list.className = 'admin-list';
    fragment.append(list);

    const renderList = () => {
      const q = this.searchQuery.trim().toLowerCase();
      const filtered = devices.filter((d) => {
        if (this.statusFilter && d.status !== this.statusFilter) return false;
        if (!q) return true;
        return d.name.toLowerCase().includes(q)
          || d.calling_ae_title.toLowerCase().includes(q)
          || d.source_ip.toLowerCase().includes(q)
          || (d.modality_hint ?? '').toLowerCase().includes(q);
      });
      list.replaceChildren();
      if (!filtered.length) {
        const empty = document.createElement('p');
        empty.className = 'admin-empty';
        empty.textContent = devices.length ? '没有匹配筛选条件的设备。' : '暂无设备。可由 DIMSE 入站自动发现，或在上方注册。';
        list.append(empty);
        return;
      }
      for (const device of filtered) {
        const row = document.createElement('div');
        row.className = 'admin-row';
        const info = document.createElement('div');
        info.className = 'admin-row-info';
        const title = document.createElement('strong');
        title.textContent = device.name;
        const meta = document.createElement('span');
        meta.textContent = [
          device.calling_ae_title,
          device.source_ip,
          device.modality_hint ?? '',
          `${device.linked_series_count} 个关联序列`,
          device.is_retrieval_source ? '已作检索源' : '',
        ].filter(Boolean).join(' · ');
        info.append(title, meta);

        const status = document.createElement('span');
        status.className = 'admin-status';
        status.dataset.status = device.status;
        status.textContent = { pending: '待批准', active: '已启用', disabled: '已禁用' }[device.status] ?? device.status;

        const actions = document.createElement('div');
        actions.className = 'admin-row-actions';
        if (device.status === 'pending') {
          actions.append(actionButton('批准', () => void this.approve(ctx, device), 'primary'));
        }
        actions.append(actionButton('编辑', () => {
          this.editingId = device.id;
          void this.render(ctx).then(() => {
            ctx.body.querySelector('.admin-editor-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          });
        }));
        const toggle = actionButton(
          device.status === 'disabled' ? '启用' : '禁用',
          () => void this.toggleStatus(ctx, device),
          device.status === 'disabled' ? 'default' : 'warning',
        );
        if (device.status === 'pending') toggle.disabled = true;
        actions.append(toggle);

        const remove = actionButton('删除', () => void this.removeDevice(ctx, device), 'danger');
        if (device.linked_series_count > 0 || device.is_retrieval_source) {
          remove.disabled = true;
          remove.title = device.is_retrieval_source
            ? '请先在「外部 PACS」停用该检索源后再删除'
            : `已关联 ${device.linked_series_count} 个影像序列，禁止删除`;
        }
        actions.append(remove);

        row.append(info, status, actions);
        list.append(row);
      }
    };

    search.addEventListener('input', () => {
      this.searchQuery = search.value;
      renderList();
    });
    statusSel.addEventListener('change', () => {
      this.statusFilter = statusSel.value;
      renderList();
    });
    renderList();
  }

  private renderPeersSection(ctx: AdminTabContext, fragment: DocumentFragment, devices: DicomDevice[]): void {
    const note = document.createElement('p');
    note.className = 'admin-section-note';
    note.textContent = '观测对端来自入站 DIMSE 连接。采纳会创建或匹配一条“待批准”设备记录，不会绕过审批，也不会自动获得出站权限。';
    fragment.append(note);

    const list = document.createElement('div');
    list.className = 'admin-list';
    if (!this.observedPeers.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = '暂无观测到的 DICOM 对端。';
      list.append(empty);
    }
    for (const peer of this.observedPeers) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = peer.calling_ae_title;
      const meta = document.createElement('span');
      meta.textContent = `${peer.remote_host} · ${
        peer.status === 'connected' ? '连接中' : peer.status === 'recent' ? '最近活跃' : '离线'
      } · 连接 ${peer.association_count} 次`;
      info.append(title, meta);

      const existing = devices.find(
        (d) => d.calling_ae_title === peer.calling_ae_title && d.source_ip === peer.remote_host,
      );
      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      const adoptBtn = actionButton(
        existing
          ? `已采纳 · ${existing.status === 'pending' ? '待批准' : existing.status === 'active' ? '已启用' : '已禁用'}`
          : '采纳为设备',
        () => void this.adoptPeer(ctx, peer),
        existing ? 'default' : 'primary',
      );
      adoptBtn.disabled = Boolean(existing);
      actions.append(adoptBtn);
      if (existing?.status === 'pending') {
        actions.append(actionButton('去设备台账批准', () => {
          this.subTab = 'registry';
          void this.render(ctx);
        }));
      }
      row.append(info, actions);
      list.append(row);
    }
    fragment.append(list);
  }

  private async submitDeviceForm(
    ctx: AdminTabContext,
    editing: DicomDevice | null,
    values: { name: string; ae: string; ip: string; modality: string | null },
  ): Promise<void> {
    if (!values.name || !values.ae || !values.ip) {
      ctx.showError('名称、AE Title 与来源 IP 不能为空');
      return;
    }
    ctx.clearError();
    try {
      if (editing) {
        await updateDevice(editing.id, {
          name: values.name,
          calling_ae_title: editing.status === 'pending' ? values.ae : null,
          source_ip: values.ip,
          modality_hint: values.modality,
        });
        this.editingId = null;
        ctx.showSuccess(`设备「${values.name}」已更新。`);
      } else {
        await registerDevice(values.name, values.ae, values.ip, values.modality);
        ctx.showSuccess(`设备「${values.name}」已注册，等待批准。`);
      }
      ctx.setDevices(await listDevices());
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async approve(ctx: AdminTabContext, device: DicomDevice): Promise<void> {
    ctx.clearError();
    try {
      await approveDevice(device.id, device.name, device.modality_hint);
      ctx.showSuccess(`设备「${device.name}」已批准并启用。`);
      ctx.setDevices(await listDevices());
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async toggleStatus(ctx: AdminTabContext, device: DicomDevice): Promise<void> {
    const disabling = device.status !== 'disabled';
    if (disabling) {
      const impact = [
        `关联影像序列：${device.linked_series_count} 个`,
        device.is_retrieval_source ? '当前正作为外部 PACS 检索源（禁用后不可查询拉取）' : null,
        '依赖该设备授权的非管理员用户将无法打开其影像。',
      ].filter(Boolean).join('\n');
      if (!window.confirm(`确认禁用设备「${device.name}（${device.calling_ae_title}）」？\n\n影响范围：\n${impact}`)) {
        return;
      }
    }
    ctx.clearError();
    try {
      await setDeviceStatus(device.id, disabling ? 'disabled' : 'active');
      ctx.showSuccess(`设备「${device.name}」已${disabling ? '禁用' : '启用'}。`);
      ctx.setDevices(await listDevices());
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async removeDevice(ctx: AdminTabContext, device: DicomDevice): Promise<void> {
    if (!window.confirm(`确认删除设备「${device.name}（${device.calling_ae_title}）」？该操作不可恢复。`)) return;
    ctx.clearError();
    try {
      await deleteDevice(device.id);
      if (this.editingId === device.id) this.editingId = null;
      ctx.showSuccess(`设备「${device.name}」已删除。`);
      ctx.setDevices(await listDevices());
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }

  private async adoptPeer(ctx: AdminTabContext, peer: ObservedDicomPeer): Promise<void> {
    ctx.clearError();
    try {
      await adoptObservedDicomPeer(peer.id, { name: `设备 ${peer.calling_ae_title}` });
      ctx.showSuccess(`已采纳 ${peer.calling_ae_title} 为待批准设备，请在「设备台账」核对后批准。`);
      ctx.setDevices(await listDevices());
      await this.render(ctx);
    } catch (error) {
      ctx.showError(errorMessage(error));
    }
  }
}
