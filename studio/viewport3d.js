/* Three.js Z-up viewport mathematically aligned with Blender Cycles & SketchUp.
 * Units: scene.json is mm -> divided by 1000 to meters, Z-up globally.
 * Walk controls: WASD move/strafe, Z/X lower/raise height, right-drag rotate look.
 * Two-point perspective shift_y matches Blender camera.shift_y via setViewOffset.
 */
(function () {
  function computeVfovDeg(lens, w, h) {
    if (!lens || lens <= 0 || !w || !h) return 45;
    return (180 / Math.PI) * 2 * Math.atan((18 / lens) * (h / Math.max(w, h)));
  }

  class Viewport3D {
    constructor(canvas, aspectFrame, onCameraChange, onModeChange) {
      this.canvas = canvas;
      this.aspectFrame = aspectFrame;
      this.onCameraChange = onCameraChange || (() => {});
      this.onModeChange = onModeChange || (() => {});

      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: false });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      if ("outputEncoding" in this.renderer && THREE.sRGBEncoding) {
        this.renderer.outputEncoding = THREE.sRGBEncoding;
      }

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x161d26);

      this.perspCam = new THREE.PerspectiveCamera(45, 16 / 10, 0.02, 500);
      this.perspCam.up.set(0, 0, 1);

      this.orthoCam = new THREE.OrthographicCamera(-10, 10, 6, -6, 0.02, 500);
      this.orthoCam.up.set(0, 0, 1);

      this.activeCam = this.perspCam;

      const hemi = new THREE.HemisphereLight(0xf6f8ff, 0x8b7e6e, 0.92);
      hemi.position.set(0, 0, 1);
      this.scene.add(hemi);
      const dir1 = new THREE.DirectionalLight(0xfff5e4, 0.55);
      dir1.position.set(8, -14, 18);
      this.scene.add(dir1);
      const dir2 = new THREE.DirectionalLight(0xd9e8ff, 0.35);
      dir2.position.set(-10, 16, 12);
      this.scene.add(dir2);

      this.groupNodes = new Map();
      this.hiddenPatterns = [];
      this.manualHiddenGroups = new Set();
      this.showRoof = true;

      this.texLoader = new THREE.TextureLoader();
      this.texCache = new Map();

      this.state = {
        eye: [8810, 6120, 1500],
        target: [11850, 2370, 1500],
        lens: 18,
        shift_y: 0.0,
        two_point: true,
        width: 1800,
        height: 1120,
        ortho_width: null,
      };

      this.mode = "orbit"; // 'orbit' | 'walk'
      this.walkHeight = 1500;
      this.keys = new Set();
      this.shiftHeld = false;
      this.altHeld = false;
      this.dragging = null;
      this._rafId = null;
      this._lastTick = performance.now();
      this._notifyTimer = null;

      this._bindEvents();
      this._startLoop();
    }

    _isTypingTarget(el) {
      if (!el) return false;
      const tag = (el.tagName || "").toUpperCase();
      if (tag === "TEXTAREA") return true;
      if (tag === "INPUT") {
        const type = (el.type || "text").toLowerCase();
        return ["text", "number", "search", "password", "email", "url"].includes(type);
      }
      return Boolean(el.isContentEditable);
    }

    _bindEvents() {
      const c = this.canvas;
      c.addEventListener("contextmenu", (e) => e.preventDefault());

      c.addEventListener("pointerdown", (e) => {
        c.focus?.();
        c.setPointerCapture(e.pointerId);
        this.dragging = {
          btn: e.button,
          x: e.clientX,
          y: e.clientY,
          eye: [...this.state.eye],
          target: [...this.state.target],
          shift_y: Number(this.state.shift_y || 0),
        };
      });

      c.addEventListener("pointermove", (e) => {
        if (!this.dragging) return;
        const dx = e.clientX - this.dragging.x;
        const dy = e.clientY - this.dragging.y;
        const d = this.dragging;

        if (d.btn === 2) {
          // Right mouse button ALWAYS rotates camera look around eye (user spec)
          if (this.state.ortho_width != null) {
            this._orbit(d.eye, d.target, -dx * 0.006, dy * 0.006);
          } else {
            this._rotateLook(d.eye, d.target, d.shift_y, -dx * 0.0045, -dy * 0.0045);
          }
        } else if (e.shiftKey) {
          this._pan(d.eye, d.target, dx, dy);
        } else if (this.mode === "walk" && this.state.ortho_width == null) {
          this._rotateLook(d.eye, d.target, d.shift_y, -dx * 0.0045, -dy * 0.0045);
        } else {
          this._orbit(d.eye, d.target, -dx * 0.006, dy * 0.006);
        }
        this.applyCamera();
        this._emitChangeDebounced();
      });

      const endDrag = () => {
        if (this.dragging) {
          this.dragging = null;
          this.onCameraChange({ ...this.state });
        }
      };
      c.addEventListener("pointerup", endDrag);
      c.addEventListener("pointercancel", endDrag);

      c.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          if (this.state.ortho_width != null) {
            const factor = e.deltaY > 0 ? 1.12 : 0.89;
            this.state.ortho_width = Math.max(800, Math.min(80000, this.state.ortho_width * factor));
          } else if (this.mode === "walk") {
            // Dolly forward/backward in walk mode
            const step = e.deltaY > 0 ? -420 : 420;
            let fx = this.state.target[0] - this.state.eye[0];
            let fy = this.state.target[1] - this.state.eye[1];
            const fl = Math.hypot(fx, fy) || 1;
            fx /= fl;
            fy /= fl;
            this.state.eye = [this.state.eye[0] + fx * step, this.state.eye[1] + fy * step, this.state.eye[2]];
            this.state.target = [this.state.target[0] + fx * step, this.state.target[1] + fy * step, this.state.target[2]];
          } else {
            const factor = e.deltaY > 0 ? 1.12 : 0.89;
            const ex = this.state.eye[0] - this.state.target[0];
            const ey = this.state.eye[1] - this.state.target[1];
            const ez = this.state.eye[2] - this.state.target[2];
            const dist = Math.hypot(ex, ey, ez);
            const nd = Math.max(250, Math.min(60000, dist * factor));
            const s = nd / (dist || 1);
            this.state.eye = [
              this.state.target[0] + ex * s,
              this.state.target[1] + ey * s,
              this.state.target[2] + ez * s,
            ];
            if (this.state.two_point) this.state.target[2] = this.state.eye[2];
          }
          this.applyCamera();
          this._emitChangeDebounced();
        },
        { passive: false }
      );

      window.addEventListener("keydown", (e) => {
        if (this._isTypingTarget(document.activeElement)) return;
        if (document.querySelector("dialog[open], .modal-overlay:not([hidden])")) return;
        this.shiftHeld = e.shiftKey;
        this.altHeld = e.altKey;
        const k = e.key.toLowerCase();
        if (["w", "a", "s", "d", "z", "x"].includes(k)) {
          if (this.state.ortho_width == null && this.mode !== "walk") {
            this.mode = "walk";
            this.onModeChange("walk");
          }
          this.keys.add(k);
        }
      });
      window.addEventListener("keyup", (e) => {
        this.shiftHeld = e.shiftKey;
        this.altHeld = e.altKey;
        this.keys.delete(e.key.toLowerCase());
      });
      window.addEventListener("blur", () => {
        this.keys.clear();
      });
      window.addEventListener("resize", () => this.resize());
    }

    _orbit(eye0, tgt0, dYaw, dPitch) {
      const vx = eye0[0] - tgt0[0];
      const vy = eye0[1] - tgt0[1];
      const vz = eye0[2] - tgt0[2];
      const r = Math.hypot(vx, vy, vz) || 1000;
      const yaw = Math.atan2(vy, vx) + dYaw;
      const pitch = Math.max(-1.48, Math.min(1.52, Math.asin(vz / r) + dPitch));
      const cp = Math.cos(pitch);
      this.state.eye = [
        tgt0[0] + r * cp * Math.cos(yaw),
        tgt0[1] + r * cp * Math.sin(yaw),
        tgt0[2] + r * Math.sin(pitch),
      ];
      if (this.state.two_point && this.state.ortho_width == null) {
        this.state.target = [tgt0[0], tgt0[1], this.state.eye[2]];
      }
    }

    _rotateLook(eye0, tgt0, shiftY0, dYaw, dPitch) {
      const vx = tgt0[0] - eye0[0];
      const vy = tgt0[1] - eye0[1];
      const vz = tgt0[2] - eye0[2];
      const r = Math.hypot(vx, vy, vz) || 2000;
      const yaw = Math.atan2(vy, vx) + dYaw;
      if (this.state.two_point) {
        // Keep vertical walls perfectly straight; vertical drag adjusts shift_y
        const hLen = Math.hypot(vx, vy) || 2000;
        this.state.target = [
          eye0[0] + hLen * Math.cos(yaw),
          eye0[1] + hLen * Math.sin(yaw),
          eye0[2],
        ];
        this.state.shift_y = Math.max(-0.22, Math.min(0.22, shiftY0 + dPitch * 0.28));
      } else {
        const pitch = Math.max(-1.3, Math.min(1.3, Math.asin(vz / r) + dPitch));
        const cp = Math.cos(pitch);
        this.state.target = [
          eye0[0] + r * cp * Math.cos(yaw),
          eye0[1] + r * cp * Math.sin(yaw),
          eye0[2] + r * Math.sin(pitch),
        ];
      }
    }

    _pan(eye0, tgt0, dx, dy) {
      const fx = tgt0[0] - eye0[0];
      const fy = tgt0[1] - eye0[1];
      const fz = tgt0[2] - eye0[2];
      const dist = Math.hypot(fx, fy, fz) || 2000;
      const fLen = Math.hypot(fx, fy) || 1;
      const rx = fy / fLen;
      const ry = -fx / fLen;
      const speed = this.state.ortho_width != null ? this.state.ortho_width * 0.0014 : dist * 0.0014;
      const mx = -rx * dx * speed;
      const my = -ry * dx * speed;
      const mz = dy * speed;
      this.state.eye = [eye0[0] + mx, eye0[1] + my, eye0[2] + mz];
      this.state.target = [tgt0[0] + mx, tgt0[1] + my, tgt0[2] + mz];
      if (this.state.two_point && this.state.ortho_width == null) {
        this.state.target[2] = this.state.eye[2];
      }
    }

    _emitChangeDebounced() {
      clearTimeout(this._notifyTimer);
      this._notifyTimer = setTimeout(() => this.onCameraChange({ ...this.state }), 40);
    }

    _startLoop() {
      const tick = (now) => {
        const dt = Math.min(0.1, (now - this._lastTick) / 1000);
        this._lastTick = now;

        if (this.mode === "walk" && this.keys.size > 0 && this.state.ortho_width == null) {
          const mul = this.shiftHeld ? 2.0 : this.altHeld ? 0.35 : 1.0;
          const speed = 2400 * mul * dt; // 2.4 m/s base
          const zSpeed = 1200 * mul * dt; // 1.2 m/s vertical Z/X
          let fx = this.state.target[0] - this.state.eye[0];
          let fy = this.state.target[1] - this.state.eye[1];
          const fl = Math.hypot(fx, fy) || 1;
          fx /= fl;
          fy /= fl;
          const rx = fy;
          const ry = -fx;
          let mx = 0, my = 0, mz = 0;
          if (this.keys.has("w")) { mx += fx * speed; my += fy * speed; }
          if (this.keys.has("s")) { mx -= fx * speed; my -= fy * speed; }
          if (this.keys.has("d")) { mx += rx * speed; my += ry * speed; }
          if (this.keys.has("a")) { mx -= rx * speed; my -= ry * speed; }
          if (this.keys.has("x")) mz += zSpeed; // raise height
          if (this.keys.has("z")) mz -= zSpeed; // lower height
          if (mx || my || mz) {
            const newZ = Math.max(300, Math.min(3000, this.state.eye[2] + mz));
            const dz = newZ - this.state.eye[2];
            this.state.eye = [this.state.eye[0] + mx, this.state.eye[1] + my, newZ];
            this.state.target = [
              this.state.target[0] + mx,
              this.state.target[1] + my,
              this.state.two_point ? newZ : this.state.target[2] + dz,
            ];
            this.applyCamera();
            this._emitChangeDebounced();
          }
        }

        this.renderer.render(this.scene, this.activeCam);
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);
    }

    setMode(mode, walkHeight) {
      this.mode = mode;
      if (walkHeight != null) {
        this.walkHeight = walkHeight;
        if (mode === "walk" && this.state.ortho_width == null) {
          this.state.eye[2] = walkHeight;
          if (this.state.two_point) this.state.target[2] = walkHeight;
          this.applyCamera();
          this.onCameraChange({ ...this.state });
        }
      }
      this.onModeChange(this.mode);
    }

    _matchesHidden(title) {
      return this.hiddenPatterns.some((pat) => title === pat || title.startsWith(pat));
    }

    applyVisibility() {
      for (const [gname, node] of this.groupNodes.entries()) {
        const roofHidden = !this.showRoof && this._matchesHidden(gname);
        node.visible = !roofHidden && !this.manualHiddenGroups.has(gname);
      }
    }

    loadSceneData(geo) {
      for (const node of this.groupNodes.values()) {
        this.scene.remove(node);
        node.traverse((ch) => {
          if (ch.geometry) ch.geometry.dispose();
          if (ch.material) ch.material.dispose();
        });
      }
      this.groupNodes.clear();
      this.hiddenPatterns = geo.hidden_groups || [];

      if (geo.world_color) {
        const [r, g, b] = geo.world_color;
        this.scene.background = new THREE.Color(r * 0.25, g * 0.27, b * 0.30);
      }

      const mats = {};
      const opacityMap = geo.opacity || {};
      const tileMap = geo.tile || {};
      const fitSet = new Set(geo.fit || []);
      const flipSet = new Set(geo.flip || []);
      const projMap = geo.project || {};

      for (const [name, entry] of Object.entries(geo.mats || {})) {
        const [hex, rough, metal, texFile, emit] = entry;
        const alpha = opacityMap[name] != null ? opacityMap[name] : 1;
        const color = new THREE.Color("#" + hex);
        const matOpts = {
          color,
          roughness: rough != null ? rough : 0.65,
          metalness: metal != null ? metal : 0.0,
          side: THREE.DoubleSide,
        };
        if (emit) {
          matOpts.emissive = color.clone();
          matOpts.emissiveIntensity = Math.min(1.8, emit * 0.45);
        }
        if (alpha < 0.99) {
          matOpts.transparent = true;
          matOpts.opacity = Math.max(0.12, alpha);
          matOpts.depthWrite = false;
        }
        const mat = new THREE.MeshStandardMaterial(matOpts);
        if (texFile) {
          let tex = this.texCache.get(texFile);
          if (!tex) {
            tex = this.texLoader.load("data/tex/" + encodeURIComponent(texFile));
            tex.wrapS = THREE.MirroredRepeatWrapping;
            tex.wrapT = THREE.MirroredRepeatWrapping;
            if ("encoding" in tex && THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
            this.texCache.set(texFile, tex);
          }
          mat.map = tex;
          mat.color.setHex(0xffffff);
        }
        mats[name] = mat;
      }

      for (const [gname, k, V, faces] of geo.objects || []) {
        let grp = this.groupNodes.get(gname);
        if (!grp) {
          grp = new THREE.Group();
          grp.name = gname;
          this.scene.add(grp);
          this.groupNodes.set(gname, grp);
        }
        const hasTex = Boolean(geo.mats[k] && geo.mats[k][3]);
        const positions = [];
        const uvs = [];

        let vmin = [Infinity, Infinity, Infinity];
        let vmax = [-Infinity, -Infinity, -Infinity];
        if (hasTex && fitSet.has(k)) {
          for (const p of V) {
            for (let i = 0; i < 3; i++) {
              if (p[i] < vmin[i]) vmin[i] = p[i];
              if (p[i] > vmax[i]) vmax[i] = p[i];
            }
          }
        }
        const vspan = [0, 1, 2].map((i) => vmax[i] - vmin[i] || 1);

        const pushVert = (pt, a_i, c_i) => {
          positions.push(pt[0] / 1000, pt[1] / 1000, pt[2] / 1000);
          if (!hasTex) return;
          let u = 0, w = 0;
          if (projMap[k]) {
            const [i0, i1, x0, y0, pw, ph] = projMap[k];
            u = (pt[i0] - x0) / pw;
            w = (pt[i1] - y0) / ph;
          } else if (fitSet.has(k)) {
            u = (pt[a_i] - vmin[a_i]) / vspan[a_i];
            w = (pt[c_i] - vmin[c_i]) / vspan[c_i];
            if (flipSet.has(k)) u = 1 - u;
          } else {
            const duv = tileMap[k] || [1000, 1000];
            u = pt[a_i] / duv[0];
            w = pt[c_i] / duv[1];
          }
          uvs.push(u, w);
        };

        for (const face of faces) {
          if (face.length < 3) continue;
          const p0 = V[face[0]], p1 = V[face[1]], p2 = V[face[2]];
          const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
          const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
          const nx = uy * vz - uz * vy;
          const ny = uz * vx - ux * vz;
          const nz = ux * vy - uy * vx;
          const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
          const axis = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
          const axes = [0, 1, 2].filter((i) => i !== axis);
          const a_i = axes[0], c_i = axes[1];

          if (face.length === 3) {
            pushVert(V[face[0]], a_i, c_i);
            pushVert(V[face[1]], a_i, c_i);
            pushVert(V[face[2]], a_i, c_i);
          } else if (face.length === 4) {
            pushVert(V[face[0]], a_i, c_i);
            pushVert(V[face[1]], a_i, c_i);
            pushVert(V[face[2]], a_i, c_i);
            pushVert(V[face[0]], a_i, c_i);
            pushVert(V[face[2]], a_i, c_i);
            pushVert(V[face[3]], a_i, c_i);
          } else {
            const contour = face.map((idx) => new THREE.Vector2(V[idx][a_i], V[idx][c_i]));
            const tris = THREE.ShapeUtils.triangulateShape(contour, []);
            for (const [i0, i1, i2] of tris) {
              pushVert(V[face[i0]], a_i, c_i);
              pushVert(V[face[i1]], a_i, c_i);
              pushVert(V[face[i2]], a_i, c_i);
            }
          }
        }

        const bg = new THREE.BufferGeometry();
        bg.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        if (hasTex && uvs.length) {
          bg.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
        }
        bg.computeVertexNormals();
        const mesh = new THREE.Mesh(bg, mats[k]);
        grp.add(mesh);
      }

      this.applyVisibility();
      this.resize();
      return [...this.groupNodes.keys()].sort();
    }

    setCamera(camSpec) {
      this.state = {
        eye: [...camSpec.eye],
        target: [...camSpec.target],
        lens: camSpec.lens != null ? Number(camSpec.lens) : 18,
        shift_y: camSpec.shift_y != null ? Number(camSpec.shift_y) : 0,
        two_point: Boolean(camSpec.two_point),
        width: Number(camSpec.width || 1800),
        height: Number(camSpec.height || 1120),
        ortho_width: camSpec.ortho_width != null ? Number(camSpec.ortho_width) : null,
      };
      this.showRoof = camSpec.show_roof !== false;
      this.applyVisibility();
      this.resize();
      this.applyCamera();
    }

    resize() {
      const parent = this.aspectFrame.parentElement;
      if (!parent) return;
      const pw = Math.max(100, parent.clientWidth - 20);
      const ph = Math.max(100, parent.clientHeight - 20);
      const targetAspect = (this.state.width || 1800) / (this.state.height || 1120);
      let fw = pw, fh = pw / targetAspect;
      if (fh > ph) {
        fh = ph;
        fw = ph * targetAspect;
      }
      this.aspectFrame.style.width = `${Math.floor(fw)}px`;
      this.aspectFrame.style.height = `${Math.floor(fh)}px`;
      this.renderer.setSize(Math.floor(fw), Math.floor(fh), false);
      this.applyCamera();
    }

    applyCamera() {
      const s = this.state;
      const w = Math.max(2, s.width || 1800);
      const h = Math.max(2, s.height || 1120);
      const eyeM = new THREE.Vector3(s.eye[0] / 1000, s.eye[1] / 1000, s.eye[2] / 1000);
      const tgtM = new THREE.Vector3(s.target[0] / 1000, s.target[1] / 1000, s.target[2] / 1000);

      const horiz = Math.hypot(s.target[0] - s.eye[0], s.target[1] - s.eye[1]);
      if (s.ortho_width != null || s.lens < 0) {
        const scaleM = Math.abs(s.ortho_width != null ? s.ortho_width : s.lens) / 1000;
        const maxWH = Math.max(w, h);
        const halfW = (scaleM * (w / maxWH)) / 2;
        const halfH = (scaleM * (h / maxWH)) / 2;
        const oc = this.orthoCam;
        oc.left = -halfW;
        oc.right = halfW;
        oc.top = halfH;
        oc.bottom = -halfH;
        oc.up.set(0, horiz < 1 ? 1 : 0, horiz < 1 ? 0 : 1);
        oc.position.copy(eyeM);
        oc.lookAt(tgtM);
        oc.updateProjectionMatrix();
        this.activeCam = oc;
      } else {
        const pc = this.perspCam;
        if (s.two_point) tgtM.z = eyeM.z;
        pc.aspect = w / h;
        pc.fov = computeVfovDeg(s.lens, w, h);
        pc.up.set(0, horiz < 1 ? 1 : 0, horiz < 1 ? 0 : 1);
        pc.position.copy(eyeM);
        pc.lookAt(tgtM);
        if (Math.abs(s.shift_y || 0) > 1e-5) {
          pc.setViewOffset(w, h, 0, -s.shift_y * Math.max(w, h), w, h);
        } else {
          pc.clearViewOffset();
        }
        pc.updateProjectionMatrix();
        this.activeCam = pc;
      }
    }
  }

  window.Viewport3D = Viewport3D;
  window.computeVfovDeg = computeVfovDeg;
})();
