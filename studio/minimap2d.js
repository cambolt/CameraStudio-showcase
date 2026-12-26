/* Interactive 2D floorplan minimap: click any preset camera pin to jump directly into walk mode. */
(function () {
  class Minimap2D {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.onMoveEye = callbacks.onMoveEye || (() => {});
      this.onRotateTarget = callbacks.onRotateTarget || (() => {});
      this.onSelectCam = callbacks.onSelectCam || (() => {});

      this.plan = null;
      this.cameras = [];
      this.activeId = null;
      this.activeState = null;
      this.hoverCam = null;
      this.dragMode = null; // 'eye' | 'dir'

      this.pad = 14;
      this._bind();
    }

    setPlan(plan) {
      this.plan = plan;
      this.draw();
    }

    setCameras(cameras, activeId, activeState) {
      this.cameras = cameras || [];
      this.activeId = activeId;
      this.activeState = activeState;
      this.draw();
    }

    _transform() {
      const b = this.plan ? this.plan.bounds : [-1500, -500, 21500, 13500];
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      const spanX = b[2] - b[0] || 1;
      const spanY = b[3] - b[1] || 1;
      const scale = Math.min((cw - this.pad * 2) / spanX, (ch - this.pad * 2) / spanY);
      const ox = (cw - spanX * scale) / 2 - b[0] * scale;
      const oy = (ch + spanY * scale) / 2 + b[1] * scale;
      return {
        toCanvas: (x, y) => [ox + x * scale, oy - y * scale],
        toWorld: (cx, cy) => [(cx - ox) / scale, (oy - cy) / scale],
        scale,
      };
    }

    _evtPos(e) {
      const r = this.canvas.getBoundingClientRect();
      return [
        ((e.clientX - r.left) / r.width) * this.canvas.width,
        ((e.clientY - r.top) / r.height) * this.canvas.height,
      ];
    }

    _handlePoint() {
      if (!this.activeState || this.activeState.ortho_width != null) return null;
      const { toCanvas } = this._transform();
      const s = this.activeState;
      const dx = s.target[0] - s.eye[0];
      const dy = s.target[1] - s.eye[1];
      const len = Math.hypot(dx, dy) || 1;
      return toCanvas(s.eye[0] + (dx / len) * 2600, s.eye[1] + (dy / len) * 2600);
    }

    _findCamAt(cx, cy) {
      const { toCanvas } = this._transform();
      let best = null;
      let bestDist = 11.5;
      for (const c of this.cameras) {
        if (c.ortho_width != null || c.lens < 0) continue;
        const [px, py] = toCanvas(c.eye[0], c.eye[1]);
        const d = Math.hypot(cx - px, cy - py);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      return best;
    }

    _bind() {
      this.canvas.addEventListener("pointerdown", (e) => {
        if (!this.plan) return;
        this.canvas.setPointerCapture(e.pointerId);
        const [cx, cy] = this._evtPos(e);
        const { toWorld } = this._transform();

        const hp = this._handlePoint();
        if (hp && Math.hypot(cx - hp[0], cy - hp[1]) < 14) {
          this.dragMode = "dir";
          return;
        }

        const hitCam = this._findCamAt(cx, cy);
        if (hitCam && hitCam.id !== this.activeId) {
          this.onSelectCam(hitCam.id, { enterWalk: true });
          return;
        }

        this.dragMode = "eye";
        const [wx, wy] = toWorld(cx, cy);
        this.onMoveEye(Math.round(wx), Math.round(wy));
      });

      this.canvas.addEventListener("pointermove", (e) => {
        if (!this.plan) return;
        const [cx, cy] = this._evtPos(e);
        if (this.dragMode) {
          const [wx, wy] = this._transform().toWorld(cx, cy);
          if (this.dragMode === "dir") this.onRotateTarget(Math.round(wx), Math.round(wy));
          else this.onMoveEye(Math.round(wx), Math.round(wy));
          return;
        }
        const hov = this._findCamAt(cx, cy);
        const prevId = this.hoverCam ? this.hoverCam.id : null;
        const nextId = hov ? hov.id : null;
        this.hoverCam = hov;
        this.canvas.style.cursor = hov ? "pointer" : "crosshair";
        if (prevId !== nextId) this.draw();
      });

      this.canvas.addEventListener("pointerleave", () => {
        if (this.hoverCam) {
          this.hoverCam = null;
          this.draw();
        }
      });

      const end = () => { this.dragMode = null; };
      this.canvas.addEventListener("pointerup", end);
      this.canvas.addEventListener("pointercancel", end);
    }

    draw() {
      const ctx = this.ctx;
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = "#0d1218";
      ctx.fillRect(0, 0, cw, ch);
      if (!this.plan) return;

      const { toCanvas } = this._transform();

      ctx.font = "11px Microsoft YaHei UI";
      ctx.textAlign = "center";
      for (const r of this.plan.rooms || []) {
        const [x0, y0] = toCanvas(r.bbox[0], r.bbox[3]);
        const [x1, y1] = toCanvas(r.bbox[2], r.bbox[1]);
        ctx.fillStyle = "rgba(40, 62, 78, 0.25)";
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        ctx.fillStyle = "rgba(170, 195, 215, 0.48)";
        ctx.fillText(r.name, (x0 + x1) / 2, (y0 + y1) / 2 + 4);
      }

      for (const rc of this.plan.rects || []) {
        const [x0, y0] = toCanvas(rc.x0, rc.y1);
        const [x1, y1] = toCanvas(rc.x1, rc.y0);
        ctx.fillStyle = rc.kind === "window" ? "#3ca3b5" : "#8094a8";
        ctx.fillRect(x0, y0, Math.max(1.3, x1 - x0), Math.max(1.3, y1 - y0));
      }

      // Preset camera pins (clickable -> enter walk mode)
      for (const c of this.cameras) {
        if (c.ortho_width != null || c.lens < 0 || c.id === this.activeId) continue;
        const [px, py] = toCanvas(c.eye[0], c.eye[1]);
        const isHov = this.hoverCam && this.hoverCam.id === c.id;
        ctx.beginPath();
        ctx.arc(px, py, isHov ? 6.5 : 4.4, 0, Math.PI * 2);
        ctx.fillStyle =
          c.selected_for_render === false
            ? "#64748b"
            : c.status === "approved"
            ? "#38b27c"
            : c.status === "needs_review"
            ? "#e09132"
            : c.height > c.width
            ? "#9c6ade"
            : "#4da3e8";
        ctx.fill();
        ctx.strokeStyle = isHov ? "#ffffff" : "rgba(10,14,18,0.85)";
        ctx.lineWidth = isHov ? 2 : 1;
        ctx.stroke();
      }

      // Active camera FOV fan + handle
      const s = this.activeState;
      if (s && s.ortho_width == null) {
        const [ex, ey] = toCanvas(s.eye[0], s.eye[1]);
        const dx = s.target[0] - s.eye[0];
        const dy = s.target[1] - s.eye[1];
        const ang = Math.atan2(dy, dx);
        const w = s.width || 1800, h = s.height || 1120;
        const hfov = 2 * Math.atan((18 / Math.max(10, s.lens || 18)) * (w / Math.max(w, h)));
        const rLen = 2800;
        const [lx, ly] = toCanvas(s.eye[0] + Math.cos(ang - hfov / 2) * rLen, s.eye[1] + Math.sin(ang - hfov / 2) * rLen);
        const [rx, ry] = toCanvas(s.eye[0] + Math.cos(ang + hfov / 2) * rLen, s.eye[1] + Math.sin(ang + hfov / 2) * rLen);
        const [fx, fy] = toCanvas(s.eye[0] + Math.cos(ang) * 2600, s.eye[1] + Math.sin(ang) * 2600);

        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(lx, ly);
        ctx.lineTo(rx, ry);
        ctx.closePath();
        ctx.fillStyle = "rgba(240, 185, 73, 0.25)";
        ctx.fill();
        ctx.strokeStyle = "#f0b949";
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(fx, fy);
        ctx.strokeStyle = "#2fc4b5";
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(fx, fy, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = "#2fc4b5";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(ex, ey, 5.8, 0, Math.PI * 2);
        ctx.fillStyle = "#f0b949";
        ctx.fill();
        ctx.strokeStyle = "#111";
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }

      // Hover tooltip
      if (this.hoverCam) {
        const txt = `${this.hoverCam.label} · 点击进入游走`;
        ctx.font = "11px Microsoft YaHei UI";
        const tw = ctx.measureText(txt).width + 14;
        const tx = Math.max(6, Math.min(cw - tw - 6, 8));
        ctx.fillStyle = "rgba(15, 22, 30, 0.92)";
        ctx.fillRect(tx, 6, tw, 20);
        ctx.strokeStyle = "#2fc4b5";
        ctx.lineWidth = 1;
        ctx.strokeRect(tx, 6, tw, 20);
        ctx.fillStyle = "#e6ecf2";
        ctx.textAlign = "left";
        ctx.fillText(txt, tx + 7, 20);
      }
    }
  }

  window.Minimap2D = Minimap2D;
})();
