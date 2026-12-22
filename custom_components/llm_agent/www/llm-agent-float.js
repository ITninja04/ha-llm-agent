//#region src/float.ts
var e = "llm-agent-float", t = "/llm-agent", n = 16, r = () => document.querySelector("home-assistant")?.hass;
function i() {
	try {
		return JSON.parse(localStorage.getItem("llm-agent-float") ?? "{}").state ?? "closed";
	} catch {
		return "closed";
	}
}
var a = (e) => e.localName === "ha-fab" || e.getAttribute("slot") === "fab" || e.id === "fab" || e.id === "tabbar";
function o(e, t) {
	let n = document.elementFromPoint(e, t);
	for (; n?.shadowRoot;) {
		let r = n.shadowRoot.elementFromPoint(e, t);
		if (!r || r === n) break;
		n = r;
	}
	return n;
}
function s(e) {
	let t = e.getBoundingClientRect();
	return !e.isConnected || !t.width || !t.height ? !1 : e.checkVisibility?.({ visibilityProperty: !0 }) ?? !0;
}
function c(e) {
	for (; e;) {
		if (a(e)) return e;
		e = e.parentElement ?? (e.getRootNode().host || null);
	}
	return null;
}
var l = class extends HTMLElement {
	#e = this.attachShadow({ mode: "open" });
	#t;
	#n;
	#r = !1;
	#i = !1;
	#a;
	#o = i();
	#s = [];
	#c = n;
	#l = 0;
	#u = 0;
	constructor() {
		super(), this.#e.innerHTML = `<style>
      :host { position: fixed; z-index: 5; inset: auto 0 0 auto; pointer-events: none; }
      /* by class: the window is appended to this same shadow root, with buttons of its own */
      .fab {
        pointer-events: auto; position: fixed; width: 56px; height: 56px; border-radius: 50%;
        right: calc(${n}px + var(--safe-area-inset-right, 0px));
        bottom: calc(var(--lift, ${n}px) + var(--safe-area-inset-bottom, 0px));
        border: none; cursor: pointer; display: grid; place-items: center;
        background: var(--primary-color, #03a9f4); color: var(--text-primary-color, #fff);
        box-shadow: 0 2px 6px rgba(0,0,0,.2), 0 8px 24px rgba(0,0,0,.18);
        --mdc-icon-size: 26px;
      }
      .fab:focus-visible { outline: 3px solid color-mix(in srgb, var(--primary-color, #03a9f4) 45%, transparent); outline-offset: 2px; }
      [hidden] { display: none !important; }
    </style><button class="fab" part="button" aria-label="LLM Agent" title="LLM Agent" hidden><ha-icon icon="mdi:robot-outline"></ha-icon></button>`, this.#t = this.#e.querySelector(".fab"), this.#t.addEventListener("click", () => void this.open("open"));
	}
	connectedCallback() {
		let e = () => {
			this.#d(), this.#f(), this.#n?.navigated();
		};
		window.addEventListener("location-changed", e), window.addEventListener("popstate", e), window.addEventListener("resize", () => this.#f()), setInterval(() => this.#d(), 1e3), this.#d();
	}
	async open(e) {
		if (this.#o = e, !this.#n) {
			if (this.#r) return;
			this.#r = !0;
			try {
				let e = new URL(import.meta.url), t = await import(
					/* @vite-ignore */
					new URL(`llm-agent-float-window.js${e.search}`, e).href
);
				this.#n = t.createWindow({
					hass: r,
					onState: (e) => {
						this.#o = e, this.#d();
					}
				}), this.#e.append(this.#n.el);
			} finally {
				this.#r = !1;
			}
		}
		this.#d();
	}
	#d() {
		let n = r();
		n?.connection && this.#a !== n.connection && (this.#a = n.connection, n.connection.subscribeMessage((t) => {
			new URL(t.item.url, location.href).pathname.endsWith(`/${e}.js`) && (this.#i = t.change_type === "removed", this.#d());
		}, { type: "frontend/subscribe_extra_js" }).catch(() => void 0));
		let i = location.pathname, a = !!n?.panels?.["llm-agent"] && !this.#i && i !== t && !i.startsWith(`${t}/`), o = this.#o !== "open" && this.#o !== "min";
		a && !o && !this.#n && !this.#r && this.open(this.#o), this.#n && (a && !o ? this.#n.show(this.#o) : this.#n.hide());
		let s = a && (o || !this.#n), c = s && this.#t.hidden;
		this.#t.hidden = !s, c && this.#f(), s && this.#p();
	}
	#f() {
		if (this.#l = performance.now() + 4e3, this.#u) return;
		let e = () => {
			this.#u = 0, this.#p(), performance.now() < this.#l && (this.#u = requestAnimationFrame(e));
		};
		e();
	}
	#p() {
		let e = this.#t;
		if (e.hidden) return;
		let t = e.getBoundingClientRect(), r = this.#s.filter(s), i = [], a = n;
		e.style.pointerEvents = "none";
		for (let e = 0; e < 3; e++) {
			let e = t.top + this.#c - a, o = r.find((n) => {
				let r = n.getBoundingClientRect();
				return r.left < t.right && r.right > t.left && r.top < e + t.height && r.bottom > e;
			}) ?? this.#m(t.left, e, t.width, t.height);
			if (!o) break;
			i.push(o), a = Math.max(a, Math.round(innerHeight - o.getBoundingClientRect().top + n / 2));
		}
		e.style.removeProperty("pointer-events"), this.#s = i, a !== this.#c && e.style.setProperty("--lift", `${this.#c = a}px`);
	}
	#m(e, t, n, r) {
		for (let i of [
			.5,
			0,
			1
		]) for (let a of [
			.5,
			0,
			1
		]) {
			let s = c(o(e + 1 + a * (n - 2), t + 1 + i * (r - 2)));
			if (s) return s;
		}
		return null;
	}
};
customElements.get(e) || (customElements.define(e, l), document.body.append(document.createElement(e)));
//#endregion
