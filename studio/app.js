/* Camera Studio SPA controller: Walk Studio, Minimap Direct-Walk, Review Queue & Static Gallery Export. */
(function () {
  const $ = (id) => document.getElementById(id);

  const state = {
    config: null,
    scene: null,
    cameras: [],
    refs: [],
    jobs: [],
    selectedId: null,
    cmpRotateDeg: 0,
    cmpMode: "side",
    curtainPct: 50,
    cmpCurtainPct: 50,
    viewport: null,
    minimap: null,
    sse: null,
    activeTab: "studio",
    exposureOverride: null,
    reviewList: [],
    reviewIdx: 0,
  };

  let toastTimer = null;
  function toast(msg, ms = 2600) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
    return data;
  }

  function currentCam() {
    return state.cameras.find((c) => c.id === state.selectedId) || null;
  }

  function bestThumbUrl(cam) {
    if (!cam || !cam.renders) return "";
    for (const tier of ["thumb", "draft", "preview", "hd", "vertical_hd", "ultra"]) {
      if (cam.renders[tier] && cam.renders[tier].url) return cam.renders[tier].url;
    }
    return "";
  }

  function updateModeUI(mode) {
    $("modeWalk").classList.toggle("active", mode === "walk");
    $("modeOrbit").classList.toggle("active", mode !== "walk");
    $("viewportHint").textContent =
      mode === "walk"
        ? "游走模式：WASD 平移 · Z/X 升降高度 · 右键旋转镜头"
        : "环绕模式：左键环绕 · 右键旋转镜头 · 按 WASD/ZX 直接游走";
  }

  function updateWorkerChip(w) {
    if (!w) return;
    const dot = $("workerDot");
    dot.className = "dot " + (w.state || "stopped");
    const txt = {
      stopped: "Cycles 未启动",
      starting: "Cycles 启动中…",
      ready: `Cycles 就绪 (${w.device || "GPU"})`,
      busy: `Cycles 渲染中 (${w.device || "GPU"})`,
      error: `Cycles 异常`,
    }[w.state] || w.state;
    $("workerText").textContent = txt;
    $("btnStartWorker").hidden = w.state === "ready" || w.state === "busy";
  }

  async function refreshGalleryStatus() {
    try {
      const st = await api("/api/export/gallery/status");
      const show = Boolean(st.exists);
      $("topGalleryLink").hidden = !show;
      $("sheetGalleryLink").hidden = !show;
      if (show) {
        const url = st.preview_url + (st.updated_at ? `?t=${Math.round(st.updated_at)}` : "");
        $("topGalleryLink").href = url;
        $("sheetGalleryLink").href = url;
      }
    } catch {}
  }

  function renderGuides() {
    const mode = $("guideSelect").value;
    const svg = $("guideOverlay");
    if (mode === "none") { svg.innerHTML = ""; return; }
    const stroke = 'stroke="rgba(255,255,255,0.42)" stroke-width="0.35"';
    if (mode === "thirds") {
      svg.innerHTML = `<line x1="33.33" y1="0" x2="33.33" y2="100" ${stroke}/>
        <line x1="66.67" y1="0" x2="66.67" y2="100" ${stroke}/>
        <line x1="0" y1="33.33" x2="100" y2="33.33" ${stroke}/>
        <line x1="0" y1="66.67" x2="100" y2="66.67" ${stroke}/>`;
    } else if (mode === "golden") {
      svg.innerHTML = `<line x1="38.2" y1="0" x2="38.2" y2="100" ${stroke}/>
        <line x1="61.8" y1="0" x2="61.8" y2="100" ${stroke}/>
        <line x1="0" y1="38.2" x2="100" y2="38.2" ${stroke}/>
        <line x1="0" y1="61.8" x2="100" y2="61.8" ${stroke}/>`;
    } else {
      svg.innerHTML = `<line x1="50" y1="0" x2="50" y2="100" ${stroke}/>
        <line x1="0" y1="50" x2="100" y2="50" ${stroke}/>`;
    }
  }

  function populateSelectors() {
    const rooms = state.scene ? state.scene.rooms : [];
    const presets = state.config ? state.config.camera_presets : {};
    const lights = state.config ? state.config.lighting_presets : {};

    const fillOpts = (el, items, allLabel) => {
      const prev = el.value;
      el.innerHTML = allLabel != null ? `<option value="">${allLabel}</option>` : "";
      for (const [val, text] of items) el.appendChild(new Option(text, val));
      if (prev && [...el.options].some((o) => o.value === prev)) el.value = prev;
    };

    const roomItems = [["whole", "整屋/公共总览"], ...rooms.map((r) => [r.id, r.name])];
    const presetItems = Object.entries(presets).map(([k, v]) => [k, `${k} · ${v.name}`]);
    const lightItems = Object.entries(lights).map(([k, v]) => [k, v.name]);

    fillOpts($("treeRoomFilter"), roomItems, "全部房间");
    fillOpts($("sheetRoomFilter"), roomItems, "全部房间");
    fillOpts($("treePresetFilter"), presetItems, "全部类别");
    fillOpts($("sheetPresetFilter"), presetItems, "全部类别");
    fillOpts($("inpRoom"), roomItems, null);
    fillOpts($("inpPreset"), presetItems, null);
    fillOpts($("inpLighting"), lightItems, null);

    const refItems = state.refs.map((r) => [r.key, `[${r.group}] ${r.name}`]);
    fillOpts($("inpRefImage"), refItems, "（无关联）");
    fillOpts($("cmpRefSelect"), refItems, "（选择实拍帧）");

    const box = $("autoPresetChecks");
    box.innerHTML = "";
    for (const [k, v] of Object.entries(presets)) {
      const lab = document.createElement("label");
      lab.className = "chk";
      lab.innerHTML = `<input type="checkbox" value="${k}" checked> ${v.name} (${k})`;
      box.appendChild(lab);
    }
  }

  function filterCams(roomId, preset, status) {
    return state.cameras.filter((c) => {
      if (roomId && c.room !== roomId) return false;
      if (preset && c.preset_type !== preset) return false;
      if (status === "queued_sel" && c.selected_for_render === false) return false;
      if (status === "unselected" && c.selected_for_render !== false) return false;
      if (status === "starred" && !(c.rating >= 1)) return false;
      if (status && !["queued_sel", "unselected", "starred"].includes(status) && c.status !== status) return false;
      return true;
    });
  }

  function renderCamList() {
    $("tabCamCount").textContent = String(state.cameras.length);
    const list = filterCams(
      $("treeRoomFilter").value,
      $("treePresetFilter").value,
      $("treeStatusFilter").value
    );
    const container = $("camList");
    container.innerHTML = "";
    for (const c of list) {
      const div = document.createElement("div");
      div.className = "cam-item" + (c.id === state.selectedId ? " selected" : "");
      const thumb = bestThumbUrl(c);
      const isVert = c.height > c.width;
      const stars = c.rating > 0 ? "★".repeat(c.rating) : "";
      div.innerHTML = `
        ${thumb ? `<img class="cam-thumb-mini" src="${thumb}" alt="">` : `<div class="cam-thumb-mini"></div>`}
        <div class="cam-meta">
          <div class="cam-title" title="${c.label}">${c.label}</div>
          <div class="cam-sub">
            <span class="tag">${c.preset_type}</span>
            ${isVert ? '<span class="tag vert">9:16</span>' : ""}
            ${c.selected_for_render !== false ? '<span class="tag approved">待渲</span>' : ""}
            ${c.status === "needs_review" ? '<span class="tag needs_review">待复核</span>' : ""}
            <span style="color:#f0b949">${stars}</span>
          </div>
        </div>
      `;
      div.onclick = () => selectCamera(c.id, { enterWalk: c.ortho_width == null && c.lens > 0 });
      container.appendChild(div);
    }

    const cmpSel = $("cmpCamSelect");
    const prevCmp = cmpSel.value || state.selectedId;
    cmpSel.innerHTML = "";
    for (const c of state.cameras) {
      cmpSel.appendChild(new Option(`${c.height > c.width ? "[9:16] " : ""}${c.label}`, c.id));
    }
    if (prevCmp && state.cameras.some((c) => c.id === prevCmp)) cmpSel.value = prevCmp;
  }

  function renderGroupList(groups) {
    $("groupCount").textContent = `(${groups.length})`;
    const box = $("groupList");
    box.innerHTML = "";
    for (const g of groups) {
      const lab = document.createElement("label");
      lab.className = "chk";
      const checked = !state.viewport.manualHiddenGroups.has(g);
      lab.innerHTML = `<input type="checkbox" ${checked ? "checked" : ""}> <span>${g}</span>`;
      lab.querySelector("input").onchange = (e) => {
        if (e.target.checked) state.viewport.manualHiddenGroups.delete(g);
        else state.viewport.manualHiddenGroups.add(g);
        state.viewport.applyVisibility();
      };
      box.appendChild(lab);
    }
  }

  function renderStars(container, rating, onChange) {
    container.innerHTML = "";
    for (let i = 1; i <= 5; i++) {
      const sp = document.createElement("span");
      sp.textContent = "★";
      if (i <= rating) sp.className = "on";
      sp.onclick = (e) => {
        e.stopPropagation();
        onChange(i === rating ? 0 : i);
      };
      container.appendChild(sp);
    }
  }

  function fillInspector(cam) {
    if (!cam) return;
    $("camIdBadge").textContent = cam.id;
    $("inpLabel").value = cam.label || "";
    $("inpRoom").value = cam.room || "general";
    $("inpPreset").value = cam.preset_type || "diag";
    $("eyeX").value = Math.round(cam.eye[0]);
    $("eyeY").value = Math.round(cam.eye[1]);
    $("eyeZ").value = Math.round(cam.eye[2]);
    $("tgtX").value = Math.round(cam.target[0]);
    $("tgtY").value = Math.round(cam.target[1]);
    $("tgtZ").value = Math.round(cam.target[2]);
    $("walkHud").textContent = `Z ${Math.round(cam.eye[2])}mm`;

    const isOrtho = cam.ortho_width != null || cam.lens < 0;
    $("chkOrtho").checked = isOrtho;
    $("orthoWrap").hidden = !isOrtho;
    $("twoPointWrap").hidden = isOrtho;
    $("inpOrthoWidth").value = isOrtho ? Math.round(Math.abs(cam.ortho_width || cam.lens)) : 16000;

    const lens = isOrtho ? 18 : Number(cam.lens || 18);
    $("inpLens").value = lens;
    $("lensVal").textContent = isOrtho ? "正交" : `${lens.toFixed(1)} mm`;
    $("inpWidth").value = cam.width || 1800;
    $("inpHeight").value = cam.height || 1120;

    $("chkTwoPoint").checked = Boolean(cam.two_point);
    $("inpShiftY").value = cam.shift_y || 0;
    $("shiftYVal").textContent = Number(cam.shift_y || 0).toFixed(3);
    $("chkRoof").checked = cam.show_roof !== false;

    $("inpLighting").value = cam.lighting || "day_warm";
    state.exposureOverride = cam.exposure != null ? Number(cam.exposure) : null;
    if (state.exposureOverride != null) {
      $("inpExposure").value = state.exposureOverride;
      $("expVal").textContent = `${state.exposureOverride.toFixed(2)} EV`;
    } else {
      $("inpExposure").value = state.scene ? state.scene.exposure : -1.49;
      $("expVal").textContent = "随预设";
    }

    $("inpStatus").value = cam.status || "pending";
    $("inpRefImage").value = cam.ref_image || "";
    $("inpNotes").value = cam.notes || "";

    renderStars($("inspectorStars"), cam.rating || 0, async (r) => {
      cam.rating = r;
      if (r >= 4 && cam.status === "pending") cam.status = "approved";
      await saveCameraObj(cam);
      fillInspector(cam);
      renderCamList();
      renderSheet();
    });

    const vfov = isOrtho ? 0 : window.computeVfovDeg(lens, cam.width, cam.height);
    $("vfovReadout").textContent = isOrtho ? "正交" : `vFOV ${vfov.toFixed(1)}°`;
  }

  function readInspectorDraft() {
    const base = currentCam() || {
      id: `cam_${Date.now()}`,
      source: "manual",
      rating: 0,
      status: "pending",
      selected_for_render: true,
      renders: {},
      hidden_groups: [],
    };
    const isOrtho = $("chkOrtho").checked;
    const eye = [Number($("eyeX").value), Number($("eyeY").value), Number($("eyeZ").value)];
    const target = [Number($("tgtX").value), Number($("tgtY").value), Number($("tgtZ").value)];
    const twoPoint = !isOrtho && $("chkTwoPoint").checked;
    if (twoPoint) target[2] = eye[2];
    return {
      ...base,
      label: $("inpLabel").value.trim() || base.label || "新机位",
      room: $("inpRoom").value || "general",
      preset_type: $("inpPreset").value || "diag",
      eye,
      target,
      lens: isOrtho ? -18.0 : Number($("inpLens").value),
      ortho_width: isOrtho ? Math.max(500, Number($("inpOrthoWidth").value) || 16000) : null,
      two_point: twoPoint,
      shift_y: isOrtho ? 0 : Number($("inpShiftY").value),
      width: Math.max(160, Number($("inpWidth").value) || 1800),
      height: Math.max(160, Number($("inpHeight").value) || 1120),
      show_roof: $("chkRoof").checked,
      lighting: $("inpLighting").value || "day_warm",
      exposure: state.exposureOverride,
      status: $("inpStatus").value || "pending",
      ref_image: $("inpRefImage").value || null,
      notes: $("inpNotes").value || "",
    };
  }

  function syncViewportFromInspector() {
    const cam = readInspectorDraft();
    state.viewport.setCamera(cam);
    state.minimap.setCameras(state.cameras, state.selectedId, state.viewport.state);
    const vfov = cam.ortho_width != null ? 0 : window.computeVfovDeg(cam.lens, cam.width, cam.height);
    $("vfovReadout").textContent = cam.ortho_width != null ? "正交" : `vFOV ${vfov.toFixed(1)}°`;
    $("walkHud").textContent = `Z ${Math.round(cam.eye[2])}mm`;
  }

  function selectCamera(id, opts = {}) {
    const cam = state.cameras.find((c) => c.id === id);
    if (!cam) return;
    state.selectedId = id;
    fillInspector(cam);
    state.viewport.setCamera(cam);
    const isOrtho = cam.ortho_width != null || cam.lens < 0;
    if (opts.enterWalk && !isOrtho) {
      state.viewport.setMode("walk");
      document.activeElement?.blur?.();
      $("glCanvas").focus?.();
      if (opts.announce) toast(`已进入游走：${cam.label}（WASD 移动 · Z/X 调高度 · 右键转镜头）`, 3200);
    } else if (isOrtho) {
      state.viewport.setMode("orbit");
    }
    state.minimap.setCameras(state.cameras, id, state.viewport.state);
    renderCamList();
    closeCurtain();
  }

  async function saveCameraObj(cam) {
    const res = await api(`/api/cameras/${encodeURIComponent(cam.id)}`, {
      method: "PUT",
      body: JSON.stringify(cam),
    });
    const idx = state.cameras.findIndex((c) => c.id === cam.id);
    if (idx >= 0) state.cameras[idx] = { ...state.cameras[idx], ...res.camera };
    else state.cameras.push(res.camera);
    return res.camera;
  }

  async function deleteCameraById(id) {
    await api(`/api/cameras/${encodeURIComponent(id)}`, { method: "DELETE" });
    state.cameras = state.cameras.filter((c) => c.id !== id);
    if (state.selectedId === id) {
      state.selectedId = state.cameras[0] ? state.cameras[0].id : null;
    }
    renderCamList();
    renderSheet();
    state.minimap.setCameras(state.cameras, state.selectedId, state.viewport.state);
  }

  function setCurtain(pct) {
    state.curtainPct = Math.max(0, Math.min(100, pct));
    $("draftImg").style.clipPath = `inset(0 0 0 ${state.curtainPct}%)`;
    $("curtainHandle").style.left = `${state.curtainPct}%`;
  }

  function closeCurtain() {
    $("curtainLayer").hidden = true;
    $("btnCurtainClose").hidden = true;
    $("curtainOpacityWrap").hidden = true;
  }

  // Contact sheet / Render Review Queue
  function renderSheet() {
    const list = filterCams(
      $("sheetRoomFilter").value,
      $("sheetPresetFilter").value,
      $("sheetStatusFilter").value
    );
    const grid = $("sheetGrid");
    grid.innerHTML = "";
    let renderedCount = 0;
    let totalSelected = 0;
    for (const c of state.cameras) {
      if (c.selected_for_render !== false) totalSelected++;
    }

    for (const c of list) {
      const thumb = bestThumbUrl(c);
      if (thumb) renderedCount++;
      const selected = c.selected_for_render !== false;
      const card = document.createElement("div");
      card.className = "card" + (selected ? " selected" : " excluded");
      const hasHd = Boolean(c.renders && (c.renders.hd || c.renders.vertical_hd || c.renders.ultra));
      const isVert = c.height > c.width;
      card.innerHTML = `
        <div class="card-img-wrap">
          ${thumb ? `<img loading="lazy" src="${thumb}" alt="">` : `<div class="empty-msg">未渲染 thumb</div>`}
          <input type="checkbox" class="card-check" title="勾选保留在渲染审核队列" ${selected ? "checked" : ""}>
          <div class="card-badges">
            ${isVert ? '<span class="tag vert">9:16</span>' : ""}
            ${hasHd ? '<span class="tag approved">HD</span>' : ""}
            ${c.status === "needs_review" ? '<span class="tag needs_review">待复核</span>' : ""}
          </div>
        </div>
        <div class="card-body">
          <div class="card-title" title="${c.label}">${c.label}</div>
          <div class="row-between">
            <div class="stars" data-cid="${c.id}"></div>
            <span class="muted small">${c.preset_type} · ${c.lens > 0 ? c.lens + "mm" : "正交"}</span>
          </div>
          <div class="card-actions">
            <button class="btn-xs" data-act="walk">3D 游走</button>
            <button class="btn-xs" data-act="cmp">对比</button>
            <div class="spacer"></div>
            <button class="btn-xs danger" data-act="del" title="删除机位">🗑</button>
          </div>
        </div>
      `;
      const chk = card.querySelector(".card-check");
      chk.onchange = async () => {
        c.selected_for_render = chk.checked;
        card.classList.toggle("selected", chk.checked);
        card.classList.toggle("excluded", !chk.checked);
        await api("/api/cameras/bulk-update", {
          method: "POST",
          body: JSON.stringify({ updates: [{ id: c.id, selected_for_render: chk.checked }] }),
        });
        renderCamList();
        const selNow = state.cameras.filter((x) => x.selected_for_render !== false).length;
        $("sheetStats").textContent = `审核队列：已选 ${selNow} / ${state.cameras.length}（当前显示 ${list.length} / 已出图 ${renderedCount}）`;
      };
      card.querySelector(".card-img-wrap").onclick = (e) => {
        if (e.target === chk) return;
        openReviewModal(list, list.indexOf(c));
      };
      renderStars(card.querySelector(".stars"), c.rating || 0, async (r) => {
        c.rating = r;
        if (r >= 4 && c.status === "pending") c.status = "approved";
        await saveCameraObj(c);
        renderSheet();
        renderCamList();
      });
      card.querySelector('[data-act="walk"]').onclick = () => {
        switchTab("studio");
        selectCamera(c.id, { enterWalk: c.ortho_width == null && c.lens > 0, announce: true });
      };
      card.querySelector('[data-act="cmp"]').onclick = () => {
        $("cmpCamSelect").value = c.id;
        switchTab("compare");
        refreshCompare();
      };
      card.querySelector('[data-act="del"]').onclick = async () => {
        if (!confirm(`确定删除机位「${c.label}」？`)) return;
        await deleteCameraById(c.id);
        toast(`已删除：${c.label}`);
      };
      grid.appendChild(card);
    }
    $("sheetStats").textContent = `审核队列：已选 ${totalSelected} / ${state.cameras.length}（当前显示 ${list.length} / 已出图 ${renderedCount}）`;
  }

  // Review Lightbox Modal
  function openReviewModal(list, idx = 0) {
    if (!list || !list.length) { toast("当前筛选下没有可审核的机位"); return; }
    state.reviewList = list.map((c) => c.id);
    state.reviewIdx = Math.max(0, Math.min(list.length - 1, idx));
    renderReviewModal();
    $("reviewModal").hidden = false;
  }

  function renderReviewModal() {
    state.reviewList = state.reviewList.filter((id) => state.cameras.some((c) => c.id === id));
    if (!state.reviewList.length) {
      $("reviewModal").hidden = true;
      return;
    }
    state.reviewIdx = (state.reviewIdx + state.reviewList.length) % state.reviewList.length;
    const cam = state.cameras.find((c) => c.id === state.reviewList[state.reviewIdx]);
    if (!cam) return;
    $("revTitle").textContent = cam.label;
    $("revCounter").textContent = `${state.reviewIdx + 1} / ${state.reviewList.length}`;
    const thumb = bestThumbUrl(cam);
    if (thumb) {
      $("revImg").src = thumb;
      $("revImg").hidden = false;
      $("revEmpty").hidden = true;
    } else {
      $("revImg").hidden = true;
      $("revEmpty").hidden = false;
    }
    $("revKeepChk").checked = cam.selected_for_render !== false;
    $("revMeta").textContent =
      `ID: ${cam.id} · 房间: ${cam.room} · 类型: ${cam.preset_type} · 镜头: ${cam.lens > 0 ? cam.lens + "mm" : "正交"} · ` +
      `画幅: ${cam.width}×${cam.height} · shift_y: ${cam.shift_y || 0} · 状态: ${cam.status}`;
  }

  async function enqueueQueueByTier(tierMode) {
    const selected = state.cameras.filter((c) => c.selected_for_render !== false && c.status !== "archived");
    if (!selected.length) { toast("审核队列为空，请先勾选要渲染的机位"); return; }
    const force = $("chkForceRender").checked;
    let items;
    if (tierMode === "missing_thumb") {
      items = state.cameras
        .filter((c) => !(c.renders && c.renders.thumb))
        .map((c) => ({ camera_id: c.id, tier: "thumb", force: false }));
      if (!items.length) { toast("所有机位均已有 thumb 预览图"); return; }
    } else if (tierMode === "auto_hd") {
      items = selected.map((c) => ({
        camera_id: c.id,
        tier: c.height > c.width ? "vertical_hd" : "hd",
        force,
      }));
    } else {
      items = selected.map((c) => ({ camera_id: c.id, tier: tierMode, force }));
    }
    const res = await api("/api/render/enqueue", {
      method: "POST",
      body: JSON.stringify({ items }),
    });
    $("queueDrawer").hidden = false;
    toast(`已提交 ${res.count} 项（入队 ${res.queued} / 缓存跳过 ${res.skipped}）`);
    await loadJobs();
  }

  // Compare tab
  function refreshCompare() {
    const cid = $("cmpCamSelect").value || state.selectedId;
    const cam = state.cameras.find((c) => c.id === cid);
    if (!cam) return;
    const tier = $("cmpTierSelect").value;
    const rec = (cam.renders || {})[tier] || (cam.renders || {}).thumb || (cam.renders || {}).draft;
    const rImg = $("cmpRenderImg");
    const rEmpty = $("cmpRenderEmpty");
    if (rec && rec.url) {
      rImg.src = rec.url;
      rImg.hidden = false;
      rEmpty.hidden = true;
    } else {
      rImg.hidden = true;
      rEmpty.hidden = false;
    }

    const refKey = $("cmpRefSelect").value || cam.ref_image || "";
    if (refKey && $("cmpRefSelect").value !== refKey) $("cmpRefSelect").value = refKey;
    const refInfo = state.refs.find((r) => r.key === refKey);
    const refImg = $("cmpRefImg");
    if (refInfo) {
      refImg.hidden = false;
      refImg.src = refInfo.url;
      const deg = (refInfo.rotate_deg || 0) + state.cmpRotateDeg;
      refImg.style.transform = deg ? `rotate(${deg}deg)` : "";
      $("cmpRefLabel").textContent = `实拍参考 · ${refInfo.name}`;
      $("cmpSplitOverlay").hidden = false;
      $("cmpSplitOverlay").src = refInfo.url;
      $("cmpSplitOverlay").style.transform = deg ? `rotate(${deg}deg)` : "";
    } else {
      refImg.hidden = true;
      refImg.removeAttribute("src");
      $("cmpRefLabel").textContent = "未选择实拍参考帧";
      $("cmpSplitOverlay").hidden = true;
      $("cmpSplitOverlay").removeAttribute("src");
    }
    $("cmpSplitBase").src = rec && rec.url ? rec.url : "";
  }

  function renderQueue() {
    const jobs = state.jobs.slice().reverse();
    const running = jobs.filter((j) => j.status === "running").length;
    const queued = jobs.filter((j) => j.status === "queued").length;
    const skipped = jobs.filter((j) => j.status === "skipped").length;
    const done = jobs.filter((j) => j.status === "done").length;
    $("queueBadge").textContent = String(running + queued);
    $("queueSummary").textContent = `运行 ${running} · 排队 ${queued} · 完成 ${done} · 缓存跳过 ${skipped}`;

    const box = $("queueList");
    box.innerHTML = "";
    for (const j of jobs.slice(0, 80)) {
      const cam = state.cameras.find((c) => c.id === j.camera_id);
      const row = document.createElement("div");
      row.className = "job-row";
      row.innerHTML = `
        <div class="row-between">
          <b>${cam ? cam.label : j.camera_id}</b>
          <span class="job-status-${j.status}">${j.status}</span>
        </div>
        <div class="row-between muted">
          <span>${j.tier} ${j.total_samples ? `· ${j.sample}/${j.total_samples} spp` : ""}</span>
          <span>${j.elapsed_s ? j.elapsed_s.toFixed(2) + "s" : ""}</span>
        </div>
        <div class="job-bar"><div style="width:${j.progress || (j.status === "done" || j.status === "skipped" ? 100 : 0)}%"></div></div>
        ${j.error ? `<div style="color:#ff9c9c;margin-top:3px">${j.error}</div>` : ""}
      `;
      box.appendChild(row);
    }
  }

  function switchTab(tab) {
    state.activeTab = tab;
    for (const b of document.querySelectorAll("#mainTabs .tab")) {
      b.classList.toggle("active", b.dataset.tab === tab);
    }
    $("viewStudio").classList.toggle("active", tab === "studio");
    $("viewSheet").classList.toggle("active", tab === "sheet");
    $("viewCompare").classList.toggle("active", tab === "compare");
    if (tab === "studio") setTimeout(() => state.viewport.resize(), 30);
    if (tab === "sheet") renderSheet();
    if (tab === "compare") refreshCompare();
  }

  async function loadCameras() {
    const data = await api("/api/cameras");
    state.cameras = data.cameras || [];
    if (!state.selectedId || !state.cameras.some((c) => c.id === state.selectedId)) {
      state.selectedId = state.cameras[0] ? state.cameras[0].id : null;
    }
    renderCamList();
    state.minimap.setCameras(state.cameras, state.selectedId, state.viewport.state);
    if (state.activeTab === "sheet") renderSheet();
    if (state.activeTab === "compare") refreshCompare();
  }

  async function loadJobs() {
    const data = await api("/api/render/jobs");
    state.jobs = data.jobs || [];
    updateWorkerChip(data.worker);
    renderQueue();
  }

  function connectSSE() {
    if (state.sse) state.sse.close();
    const es = new EventSource("/api/render/stream");
    state.sse = es;
    es.addEventListener("worker_status", (e) => updateWorkerChip(JSON.parse(e.data)));
    es.addEventListener("job_queued", () => loadJobs());
    es.addEventListener("job_started", (e) => {
      const d = JSON.parse(e.data);
      const j = state.jobs.find((x) => x.job_id === d.job_id);
      if (j) Object.assign(j, d);
      else state.jobs.push(d);
      renderQueue();
    });
    es.addEventListener("render_progress", (e) => {
      const d = JSON.parse(e.data);
      const j = state.jobs.find((x) => x.job_id === d.job_id);
      if (j) {
        j.sample = d.sample;
        j.total_samples = d.total_samples;
        j.progress = d.progress;
        renderQueue();
      }
    });
    es.addEventListener("job_done", async (e) => {
      await loadCameras();
      await loadJobs();
      const d = JSON.parse(e.data);
      toast(`渲染完成: ${d.camera_id} [${d.tier}] (${d.elapsed_s}s)`);
    });
    es.addEventListener("job_skipped", () => loadJobs());
    es.addEventListener("job_failed", (e) => {
      const d = JSON.parse(e.data);
      toast(`渲染失败: ${d.camera_id} - ${d.error}`, 4000);
      loadJobs();
    });
    es.addEventListener("job_cancelled", () => loadJobs());
    es.addEventListener("cameras_updated", () => loadCameras());
  }

  async function loadProjectWorkspace() {
    $("sceneLoading").hidden = false;
    state.config = await api("/api/config");
    state.scene = await api("/api/scene");
    const [refsData, geo, plan] = await Promise.all([
      api("/api/refs"),
      api("/api/scene/geometry"),
      api("/api/scene/floorplan"),
    ]);
    state.refs = refsData.items || [];
    updateWorkerChip(state.config.worker);
    populateSelectors();

    const groups = state.viewport.loadSceneData(geo);
    renderGroupList(groups);
    state.minimap.setPlan(plan);

    await loadCameras();
    await loadJobs();
    await refreshGalleryStatus();
    if (state.selectedId) selectCamera(state.selectedId);
    $("sceneLoading").hidden = true;
  }

  function bindCurtainDrag(handleEl, frameEl, onPct) {
    let dragging = false;
    handleEl.addEventListener("pointerdown", (e) => {
      dragging = true;
      handleEl.setPointerCapture(e.pointerId);
    });
    handleEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const r = frameEl.getBoundingClientRect();
      onPct(((e.clientX - r.left) / r.width) * 100);
    });
    const end = () => { dragging = false; };
    handleEl.addEventListener("pointerup", end);
    handleEl.addEventListener("pointercancel", end);
  }

  function bindUI() {
    for (const b of document.querySelectorAll("#mainTabs .tab")) {
      b.onclick = () => switchTab(b.dataset.tab);
    }

    $("projectSelect").onchange = async (e) => {
      await api("/api/projects/select", { method: "POST", body: JSON.stringify({ id: e.target.value }) });
      state.selectedId = null;
      await loadProjectWorkspace();
    };

    $("btnStartWorker").onclick = async () => {
      try {
        $("btnStartWorker").disabled = true;
        toast("正在启动并预热常驻 Cycles Worker…");
        const res = await api("/api/worker/start", { method: "POST" });
        updateWorkerChip(res.worker);
        toast(`Worker 已就绪 (${res.worker.device})，场景加载 ${res.load.load_s || 0}s`);
      } catch (err) {
        toast("Worker 启动失败: " + err.message, 4500);
      } finally {
        $("btnStartWorker").disabled = false;
      }
    };

    $("btnQueueDrawer").onclick = () => { $("queueDrawer").hidden = !$("queueDrawer").hidden; };
    $("btnCloseQueue").onclick = () => { $("queueDrawer").hidden = true; };
    $("btnCancelAllJobs").onclick = async () => {
      await api("/api/render/cancel-all", { method: "POST" });
      toast("已取消队列任务");
      await loadJobs();
    };

    for (const id of ["treeRoomFilter", "treePresetFilter", "treeStatusFilter"]) {
      $(id).onchange = renderCamList;
    }
    for (const id of ["sheetRoomFilter", "sheetPresetFilter", "sheetStatusFilter"]) {
      $(id).onchange = renderSheet;
    }

    $("modeOrbit").onclick = () => state.viewport.setMode("orbit");
    $("modeWalk").onclick = () => {
      state.viewport.setMode("walk");
      $("glCanvas").focus?.();
    };
    for (const b of document.querySelectorAll("#walkHeights button")) {
      b.onclick = () => {
        document.querySelectorAll("#walkHeights button").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        state.viewport.setMode("walk", Number(b.dataset.h));
      };
    }
    $("chkRoof").onchange = (e) => {
      state.viewport.showRoof = e.target.checked;
      state.viewport.applyVisibility();
    };
    $("btnRoofQuick").onclick = () => {
      $("chkRoof").checked = !$("chkRoof").checked;
      $("chkRoof").dispatchEvent(new Event("change"));
    };
    $("btnGroupsAllOn").onclick = () => {
      state.viewport.manualHiddenGroups.clear();
      state.viewport.applyVisibility();
      renderGroupList([...state.viewport.groupNodes.keys()].sort());
    };
    $("guideSelect").onchange = renderGuides;
    $("chkMinimap").onchange = (e) => { $("minimapBox").hidden = !e.target.checked; };
    $("btnMinimapExpand").onclick = () => {
      $("minimapBox").classList.toggle("expanded");
      state.minimap.draw();
    };

    for (const id of ["eyeX", "eyeY", "eyeZ", "tgtX", "tgtY", "tgtZ", "inpWidth", "inpHeight", "inpOrthoWidth"]) {
      $(id).onchange = syncViewportFromInspector;
    }
    $("inpLens").oninput = () => {
      $("lensVal").textContent = `${Number($("inpLens").value).toFixed(1)} mm`;
      syncViewportFromInspector();
    };
    $("inpShiftY").oninput = () => {
      $("shiftYVal").textContent = Number($("inpShiftY").value).toFixed(3);
      syncViewportFromInspector();
    };
    $("chkTwoPoint").onchange = () => {
      if ($("chkTwoPoint").checked) $("tgtZ").value = $("eyeZ").value;
      syncViewportFromInspector();
    };
    $("chkOrtho").onchange = () => {
      const o = $("chkOrtho").checked;
      $("orthoWrap").hidden = !o;
      $("twoPointWrap").hidden = o;
      syncViewportFromInspector();
    };
    for (const b of document.querySelectorAll("#aspectBtns button")) {
      b.onclick = () => {
        $("inpWidth").value = b.dataset.w;
        $("inpHeight").value = b.dataset.h;
        syncViewportFromInspector();
      };
    }
    $("inpExposure").oninput = () => {
      state.exposureOverride = Number($("inpExposure").value);
      $("expVal").textContent = `${state.exposureOverride.toFixed(2)} EV`;
    };
    $("btnResetExp").onclick = () => {
      state.exposureOverride = null;
      $("expVal").textContent = "随预设";
    };

    // Action bar
    $("btnDraft").onclick = async () => {
      const btn = $("btnDraft");
      btn.disabled = true;
      btn.textContent = "渲染草图中…";
      try {
        const cam = readInspectorDraft();
        const res = await api("/api/render/draft", {
          method: "POST",
          body: JSON.stringify({ camera: cam, tier: "draft" }),
        });
        $("draftImg").src = res.url;
        $("draftTag").textContent = `Cycles 草图 ${res.width}×${res.height} · ${res.elapsed_s}s`;
        $("curtainLayer").hidden = false;
        $("btnCurtainClose").hidden = false;
        $("curtainOpacityWrap").hidden = false;
        setCurtain(50);
        toast(`草图完成: ${res.elapsed_s}s`);
      } catch (err) {
        toast("草图失败: " + err.message, 4500);
      } finally {
        btn.disabled = false;
        btn.textContent = "⚡ 出草图 (~1s)";
      }
    };

    $("btnDirectRender").onclick = async () => {
      const btn = $("btnDirectRender");
      btn.disabled = true;
      btn.textContent = "渲染高清图中…";
      try {
        const cam = readInspectorDraft();
        const res = await api("/api/render/direct", {
          method: "POST",
          body: JSON.stringify({ camera: cam, save: true, tier: "auto" }),
        });
        $("directTitle").textContent = `${res.label}（${res.tier}）`;
        $("directMeta").textContent = `${res.width}×${res.height} · ${res.samples}spp · ${res.elapsed_s}s`;
        $("directImg").src = res.url;
        $("directDownload").href = res.url;
        $("directDownload").download = `${res.camera_id}.png`;
        $("directModal").hidden = false;
        await loadCameras();
        toast(`高清出图完成：${res.elapsed_s}s`, 3500);
      } catch (err) {
        toast("出图失败: " + err.message, 4500);
      } finally {
        btn.disabled = false;
        btn.textContent = "📸 直接出高清图";
      }
    };
    $("btnDirectClose").onclick = () => { $("directModal").hidden = true; };

    $("btnCurtainClose").onclick = closeCurtain;
    $("curtainOpacity").oninput = (e) => {
      $("draftImg").style.opacity = String(Number(e.target.value) / 100);
    };
    bindCurtainDrag($("curtainHandle"), $("aspectFrame"), setCurtain);

    $("btnOverwriteCam").onclick = async () => {
      const cam = readInspectorDraft();
      await saveCameraObj(cam);
      renderCamList();
      toast(`已保存机位: ${cam.label}`);
    };
    $("btnSaveAsNew").onclick = async () => {
      const cam = readInspectorDraft();
      cam.id = `manual_${Date.now().toString(36)}`;
      cam.source = "manual";
      cam.label = cam.label + " (副本)";
      cam.selected_for_render = true;
      cam.renders = {};
      await saveCameraObj(cam);
      selectCamera(cam.id);
      toast(`已新建机位: ${cam.label}`);
    };
    $("btnDeleteCam").onclick = async () => {
      const cam = currentCam();
      if (!cam || !confirm(`确定删除机位「${cam.label}」？`)) return;
      await deleteCameraById(cam.id);
      if (state.selectedId) selectCamera(state.selectedId);
      toast("已删除机位");
    };
    $("btnExportSkp").onclick = async () => {
      try {
        toast("正在通过 SketchUp C API 回写场景副本…");
        const ids = state.cameras.filter((c) => c.selected_for_render !== false).map((c) => c.id);
        const res = await api("/api/export/skp-scenes", {
          method: "POST",
          body: JSON.stringify({ camera_ids: ids.length ? ids : undefined }),
        });
        const warn = res.shift_y_warnings?.length
          ? `（${res.shift_y_warnings.length} 个机位含 shift_y，SKP 已保留视角方向）`
          : "";
        toast(`导出成功: ${res.scenes_added} 场景, 最大误差 ${res.max_eye_err_mm}mm ${warn}`, 5000);
      } catch (err) {
        toast("SKP 导出失败: " + err.message, 4500);
      }
    };

    // Auto generate modal
    $("btnAutoGen").onclick = () => $("dlgAutoGen").showModal();
    $("btnConfirmAutoGen").onclick = async () => {
      const cats = [...document.querySelectorAll("#autoPresetChecks input:checked")].map((x) => x.value);
      try {
        toast("正在生成精简候选机位并检测穿墙遮挡…");
        const res = await api("/api/cameras/auto-generate", {
          method: "POST",
          body: JSON.stringify({
            categories: cats,
            replace_auto: $("chkReplaceAuto").checked,
            use_cycles_raycast: $("chkUseCyclesRay").checked,
            curated: true,
          }),
        });
        await loadCameras();
        const cr = res.collision_report || {};
        toast(`已生成 ${res.generated} 个机位（微调 ${cr.adjusted || 0} / 待复核 ${cr.needs_review || 0}）`, 4500);
      } catch (err) {
        toast("自动布机失败: " + err.message, 4500);
      }
    };
    $("btnResetSceneCams").onclick = async () => {
      if (!confirm("重置为 scene.json 原始 22 个机位？")) return;
      await api("/api/cameras/reset-from-scene", { method: "POST" });
      await loadCameras();
      toast("已恢复原始机位");
    };

    // Contact Sheet / Review Queue toolbar
    $("btnSheetSelectAll").onclick = async () => {
      const ids = filterCams($("sheetRoomFilter").value, $("sheetPresetFilter").value, $("sheetStatusFilter").value).map((c) => c.id);
      await api("/api/cameras/bulk-update", { method: "POST", body: JSON.stringify({ action: "select_all", ids }) });
      await loadCameras();
    };
    $("btnSheetSelectNone").onclick = async () => {
      const ids = filterCams($("sheetRoomFilter").value, $("sheetPresetFilter").value, $("sheetStatusFilter").value).map((c) => c.id);
      await api("/api/cameras/bulk-update", { method: "POST", body: JSON.stringify({ action: "select_none", ids }) });
      await loadCameras();
    };
    $("btnDeleteUnselected").onclick = async () => {
      const cnt = state.cameras.filter((c) => c.selected_for_render === false).length;
      if (!cnt) { toast("没有未勾选的机位"); return; }
      if (!confirm(`确定永久删除 ${cnt} 个未勾选的机位？`)) return;
      const res = await api("/api/cameras/bulk-update", { method: "POST", body: JSON.stringify({ action: "delete_unselected" }) });
      await loadCameras();
      toast(`已删除 ${res.deleted} 个未勾选机位`);
    };
    $("btnStartReview").onclick = () => {
      const list = filterCams($("sheetRoomFilter").value, $("sheetPresetFilter").value, $("sheetStatusFilter").value);
      openReviewModal(list, 0);
    };
    $("btnBatchMissingThumb").onclick = () => enqueueQueueByTier("missing_thumb");
    $("btnBatchQueueHd").onclick = () => enqueueQueueByTier("auto_hd");
    $("btnBatchUltra").onclick = () => enqueueQueueByTier("ultra");
    $("btnExportGallery").onclick = async () => {
      try {
        toast("正在打包生成静态展示页…");
        const res = await api("/api/export/gallery", {
          method: "POST",
          body: JSON.stringify({ only_selected: false, include_refs: false }),
        });
        await refreshGalleryStatus();
        toast(`展示页已生成：共 ${res.count} 张效果图（点击「打开展示页 ↗」查看）`, 4500);
      } catch (err) {
        toast("生成展示页失败: " + err.message, 4500);
      }
    };

    // Review modal events
    $("btnRevClose").onclick = () => { $("reviewModal").hidden = true; };
    $("btnRevPrev").onclick = () => { state.reviewIdx--; renderReviewModal(); };
    $("btnRevNext").onclick = () => { state.reviewIdx++; renderReviewModal(); };
    $("revKeepChk").onchange = async (e) => {
      const cam = state.cameras.find((c) => c.id === state.reviewList[state.reviewIdx]);
      if (!cam) return;
      cam.selected_for_render = e.target.checked;
      await api("/api/cameras/bulk-update", {
        method: "POST",
        body: JSON.stringify({ updates: [{ id: cam.id, selected_for_render: e.target.checked }] }),
      });
      renderSheet();
      renderCamList();
    };
    $("btnRevDelete").onclick = async () => {
      const cid = state.reviewList[state.reviewIdx];
      if (!cid) return;
      await deleteCameraById(cid);
      toast("已从队列删除");
      renderReviewModal();
    };
    $("btnRevWalk").onclick = () => {
      const cid = state.reviewList[state.reviewIdx];
      $("reviewModal").hidden = true;
      switchTab("studio");
      selectCamera(cid, { enterWalk: true, announce: true });
    };
    window.addEventListener("keydown", async (e) => {
      if ($("reviewModal").hidden) return;
      if (e.key === "Escape") $("reviewModal").hidden = true;
      else if (e.key === "ArrowLeft") { state.reviewIdx--; renderReviewModal(); }
      else if (e.key === "ArrowRight") { state.reviewIdx++; renderReviewModal(); }
      else if (e.key === " ") {
        e.preventDefault();
        $("revKeepChk").checked = !$("revKeepChk").checked;
        $("revKeepChk").dispatchEvent(new Event("change"));
      } else if (e.key === "Delete") {
        $("btnRevDelete").click();
      }
    });

    // Compare tab
    $("cmpCamSelect").onchange = refreshCompare;
    $("cmpTierSelect").onchange = refreshCompare;
    $("cmpRefSelect").onchange = refreshCompare;
    $("btnCmpRotate").onclick = () => {
      state.cmpRotateDeg = (state.cmpRotateDeg + 90) % 360;
      refreshCompare();
    };
    $("btnCmpBind").onclick = async () => {
      const cid = $("cmpCamSelect").value;
      const cam = state.cameras.find((c) => c.id === cid);
      if (!cam) return;
      cam.ref_image = $("cmpRefSelect").value || null;
      await saveCameraObj(cam);
      toast("已绑定参考图到此机位");
    };
    $("cmpModeSide").onclick = () => {
      state.cmpMode = "side";
      $("cmpModeSide").classList.add("active");
      $("cmpModeSplit").classList.remove("active");
      $("compareStage").hidden = false;
      $("compareSplitStage").hidden = true;
    };
    $("cmpModeSplit").onclick = () => {
      state.cmpMode = "split";
      $("cmpModeSplit").classList.add("active");
      $("cmpModeSide").classList.remove("active");
      $("compareStage").hidden = true;
      $("compareSplitStage").hidden = false;
    };
    $("btnCmpRenderNow").onclick = async () => {
      const cid = $("cmpCamSelect").value;
      const tier = $("cmpTierSelect").value;
      if (!cid) return;
      await api("/api/render/enqueue", {
        method: "POST",
        body: JSON.stringify({ items: [{ camera_id: cid, tier, force: true }] }),
      });
      $("queueDrawer").hidden = false;
      toast(`已提交重渲: ${cid} [${tier}]`);
      await loadJobs();
    };
    bindCurtainDrag($("cmpSplitHandle"), $("cmpSplitFrame"), (pct) => {
      state.cmpCurtainPct = Math.max(0, Math.min(100, pct));
      $("cmpSplitTop").style.clipPath = `inset(0 ${100 - state.cmpCurtainPct}% 0 0)`;
      $("cmpSplitHandle").style.left = `${state.cmpCurtainPct}%`;
    });
  }

  async function init() {
    state.viewport = new window.Viewport3D(
      $("glCanvas"),
      $("aspectFrame"),
      (s) => {
        $("eyeX").value = Math.round(s.eye[0]);
        $("eyeY").value = Math.round(s.eye[1]);
        $("eyeZ").value = Math.round(s.eye[2]);
        $("tgtX").value = Math.round(s.target[0]);
        $("tgtY").value = Math.round(s.target[1]);
        $("tgtZ").value = Math.round(s.target[2]);
        $("walkHud").textContent = `Z ${Math.round(s.eye[2])}mm`;
        if (s.shift_y != null) {
          $("inpShiftY").value = s.shift_y.toFixed(3);
          $("shiftYVal").textContent = Number(s.shift_y).toFixed(3);
        }
        if (s.ortho_width != null) $("inpOrthoWidth").value = Math.round(s.ortho_width);
        state.minimap.setCameras(state.cameras, state.selectedId, s);
      },
      (mode) => updateModeUI(mode)
    );

    state.minimap = new window.Minimap2D($("minimapCanvas"), {
      onMoveEye: (wx, wy) => {
        const s = state.viewport.state;
        const dx = s.target[0] - s.eye[0];
        const dy = s.target[1] - s.eye[1];
        s.eye = [wx, wy, s.eye[2]];
        s.target = [wx + dx, wy + dy, s.two_point ? s.eye[2] : s.target[2]];
        state.viewport.applyCamera();
        $("eyeX").value = Math.round(s.eye[0]);
        $("eyeY").value = Math.round(s.eye[1]);
        $("tgtX").value = Math.round(s.target[0]);
        $("tgtY").value = Math.round(s.target[1]);
        state.minimap.setCameras(state.cameras, state.selectedId, s);
      },
      onRotateTarget: (wx, wy) => {
        const s = state.viewport.state;
        s.target = [wx, wy, s.two_point ? s.eye[2] : s.target[2]];
        state.viewport.applyCamera();
        $("tgtX").value = Math.round(s.target[0]);
        $("tgtY").value = Math.round(s.target[1]);
        state.minimap.setCameras(state.cameras, state.selectedId, s);
      },
      onSelectCam: (id, opts) => selectCamera(id, { enterWalk: opts?.enterWalk ?? true, announce: true }),
    });

    bindUI();
    renderGuides();

    const projData = await api("/api/projects");
    const sel = $("projectSelect");
    for (const p of projData.projects) sel.appendChild(new Option(p.name, p.id));
    sel.value = projData.active;

    await loadProjectWorkspace();
    connectSSE();
  }

  init().catch((err) => {
    console.error(err);
    $("sceneLoading").textContent = "加载失败: " + err.message;
  });
})();
