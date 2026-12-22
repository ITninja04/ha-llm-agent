// The panel settings behind the gear: how the panel looks and works in this browser, this
// person's default model, and the way into the integration's own settings.
import type { ReactNode, RefObject } from "react";
import { Button } from "../components/ui/button";
import { Checkbox, NativeSelect } from "../components/ui/field";
import { IconButton } from "../components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { t } from "../i18n";
import type { Prefs as PrefsData } from "../types";
import { openInHa } from "../views/settings";
import { usePanel, useStore } from "./hooks";

export function Prefs({ header }: { header: RefObject<HTMLElement | null> }) {
  const store = usePanel();
  const open = useStore((s) => s.showPrefs);
  return (
    <Popover
      open={open}
      onOpenChange={(next, why) => {
        // Escape that closed this is used up, or the floating window around an embedded
        // panel would close on it too.
        if (why.reason === "escape-key") why.event.preventDefault();
        store.showPrefs = next;
      }}
    >
      <PopoverTrigger render={<IconButton icon="mdi:cog-outline" label={t("panel_settings")} className="gear" />} />
      {open && (
        <PopoverContent
          anchor={header}
          sideOffset={5}
          alignOffset={12}
          aria-label={t("panel_settings")}
          className="prefs scaled flex w-[min(374px,calc(100vw-24px))] flex-col gap-3 p-4 text-[14px] animate-pop motion-reduce:animate-none"
        >
          <Fields />
        </PopoverContent>
      )}
    </Popover>
  );
}

function Fields() {
  const store = usePanel();
  const prefs = useStore((s) => s.prefs);
  const member = useStore((s) => s.member);
  const admin = useStore((s) => s.admin);
  const info = useStore((s) => s.info);
  const mine = info?.my_default;
  const name = mine
    ? `${info?.providers.find((x) => x.id === mine.provider_id)?.name ?? "?"} \u00b7 ${mine.model || t("model_provider_default")}`
    : t("provider_default");

  const pick = <K extends "theme" | "size" | "send">(key: K, label: string, options: [PrefsData[K], string][]) => (
    <label className="flex items-center justify-between gap-2">
      {label}
      <NativeSelect value={prefs[key]} onChange={(e) => store.setPref(key, e.target.value as PrefsData[K])}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
  const check = (key: "compact" | "toolsOpen" | "showUsage", label: string) => (
    <label className="flex items-center gap-2.5">
      <Checkbox checked={prefs[key]} onChange={(e) => store.setPref(key, e.target.checked)} />
      {label}
    </label>
  );
  return (
    <>
      {pick("theme", t("theme"), [
        ["auto", t("theme_auto")],
        ["light", t("theme_light")],
        ["dark", t("theme_dark")],
      ])}
      {pick("size", t("text_size"), [
        ["small", t("size_small")],
        ["normal", t("size_normal")],
        ["large", t("size_large")],
      ])}
      {pick("send", t("send_with"), [
        ["enter", "Enter"],
        ["ctrl", "Ctrl+Enter"],
      ])}
      {check("compact", t("compact_layout"))}
      {check("toolsOpen", t("expand_tools"))}
      {check("showUsage", t("show_usage"))}
      {!member && (
        <Section>
          <div className="w-full">{t("my_default", { model: name })}</div>
          <Button variant="secondary" size="sm" onClick={() => void store.setMyDefault()}>
            {t("use_current_model")}
          </Button>
          {mine && (
            <Button variant="outline" size="sm" onClick={() => void store.setMyDefault(true)}>
              {t("clear")}
            </Button>
          )}
        </Section>
      )}
      {admin && (
        <Section>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              store.showPrefs = false;
              store.showSettings = true;
            }}
          >
            {t("integration_settings")}
          </Button>
          <Button variant="outline" size="sm" onClick={openInHa}>
            {t("open_in_ha")}
          </Button>
        </Section>
      )}
      <div className="text-[12px] leading-[1.45] text-muted-foreground">{t("prefs_hint")}</div>
    </>
  );
}

function Section({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">{children}</div>;
}
