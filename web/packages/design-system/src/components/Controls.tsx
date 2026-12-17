"use client";

import clsx from "clsx";
import { RefreshIcon, SlidersIcon, VolumeOffIcon, VolumeOnIcon } from "../icons/index.js";
import {
  GLASS_PRESET_LIST,
  MATERIALS,
  useMaterial,
  type Material,
} from "../lib/material.js";
import { playSound, useSound } from "../lib/sound.js";
import { Button, type ButtonSize, type ButtonVariant } from "./Button.js";

export interface SoundToggleProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}

/** Opt-in procedural sound toggle backed by the shared Web Audio store. */
export function SoundToggle({
  variant = "outline",
  size = "sm",
  className,
}: SoundToggleProps) {
  const { enabled, setEnabled } = useSound();
  return (
    <Button
      variant={variant}
      size={size}
      aria-pressed={enabled}
      leadingIcon={enabled ? <VolumeOnIcon size={16} /> : <VolumeOffIcon size={16} />}
      className={className}
      onClick={() => setEnabled(!enabled)}
    >
      {enabled ? "Sound: ON" : "Sound: OFF"}
    </Button>
  );
}

interface SliderControlProps {
  id: string;
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

function SliderControl({
  id,
  label,
  value,
  unit,
  min,
  max,
  step = 1,
  onChange,
}: SliderControlProps) {
  return (
    <label htmlFor={id} style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
      <span
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          fontSize: "var(--p-text-label)",
        }}
      >
        <span style={{ color: "var(--ink-secondary)" }}>{label}</span>
        <span className="lumen-mono" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>
          {value}
          {unit}
        </span>
      </span>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="lumen-range"
      />
    </label>
  );
}

const MATERIAL_LABELS: Readonly<Record<Material, string>> = {
  solid: "Solid",
  frosted: "Frosted",
  liquid: "Liquid",
};

export interface OpticsInspectorProps {
  className?: string;
}

/**
 * Live darkroom Surface & Optics Inspector driving `MaterialProvider`:
 * switches `solid | frosted | liquid`, selects any of the 5 calibrated presets,
 * and tunes blur, transparency, roundness, refraction, dispersion, glare, and light angle.
 */
export function OpticsInspector({ className }: OpticsInspectorProps) {
  const { material, preset, config, setMaterial, setPreset, updateConfig, resetConfig } =
    useMaterial();

  return (
    <section
      aria-label="Surface and Optics Inspector"
      className={clsx("lumen-optics-inspector", className)}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--p-space-3)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)" }}>
          <SlidersIcon size={18} />
          <h3 style={{ margin: 0, fontSize: "var(--p-text-title)", fontWeight: 600 }}>
            Surface &amp; Optics
          </h3>
        </div>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<RefreshIcon size={14} />}
          onClick={() => {
            playSound("select");
            resetConfig();
          }}
        >
          Reset
        </Button>
      </div>

      {/* Material mode switcher */}
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
        <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
          Material
        </span>
        <div
          role="group"
          aria-label="Optical material mode"
          className="lumen-seg-bar"
          style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}
        >
          {MATERIALS.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={material === mode}
              className="lumen-seg-option"
              onClick={() => {
                playSound("select");
                setMaterial(mode);
              }}
            >
              {MATERIAL_LABELS[mode]}
            </button>
          ))}
        </div>
      </div>

      {/* 5 Curated Presets */}
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
        <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
          Presets
        </span>
        <div
          role="group"
          aria-label="Optical glass presets"
          className="lumen-seg-bar"
          style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}
        >
          {GLASS_PRESET_LIST.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={preset === entry.id}
              className="lumen-seg-option"
              onClick={() => {
                playSound("select");
                setPreset(entry.id);
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      {material === "solid" ? (
        <p style={{ margin: 0, fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
          Solid matte OLED surfaces active with zero backdrop blur. Select Frosted or Liquid to
          tune optical parameters live.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
          {material === "liquid" ? (
            <>
              <SliderControl
                id="optics-liquid-blur"
                label="Liquid Blur"
                value={config.liquidBlur}
                unit="px"
                min={0}
                max={40}
                step={0.5}
                onChange={(v) => updateConfig({ liquidBlur: v })}
              />
              <SliderControl
                id="optics-liquid-transparency"
                label="Transparency"
                value={config.liquidTransparency}
                unit="%"
                min={0}
                max={95}
                onChange={(v) => updateConfig({ liquidTransparency: v })}
              />
              <SliderControl
                id="optics-refraction"
                label="Rim Refraction"
                value={config.refraction}
                unit="%"
                min={0}
                max={300}
                step={5}
                onChange={(v) => updateConfig({ refraction: v })}
              />
              <SliderControl
                id="optics-dispersion"
                label="RGB Dispersion"
                value={config.dispersion}
                unit="%"
                min={0}
                max={100}
                step={2}
                onChange={(v) => updateConfig({ dispersion: v })}
              />
            </>
          ) : (
            <>
              <SliderControl
                id="optics-frosted-blur"
                label="Frosted Blur"
                value={config.frostedBlur}
                unit="px"
                min={0}
                max={60}
                onChange={(v) => updateConfig({ frostedBlur: v })}
              />
              <SliderControl
                id="optics-frosted-transparency"
                label="Transparency"
                value={config.frostedTransparency}
                unit="%"
                min={0}
                max={95}
                onChange={(v) => updateConfig({ frostedTransparency: v })}
              />
            </>
          )}

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: "var(--p-space-3)",
            }}
          >
            <SliderControl
              id="optics-glare"
              label="Edge Glare"
              value={config.glare}
              unit="%"
              min={0}
              max={100}
              onChange={(v) => updateConfig({ glare: v })}
            />
            <SliderControl
              id="optics-rim-depth"
              label="Rim Depth"
              value={config.rimDepth}
              unit="px"
              min={1}
              max={14}
              step={0.5}
              onChange={(v) => updateConfig({ rimDepth: v })}
            />
            <SliderControl
              id="optics-radius"
              label="Radius"
              value={config.radius}
              unit="px"
              min={0}
              max={36}
              onChange={(v) => updateConfig({ radius: v })}
            />
            <SliderControl
              id="optics-light-angle"
              label="Light Angle"
              value={config.lightAngle}
              unit="deg"
              min={0}
              max={359}
              onChange={(v) => updateConfig({ lightAngle: v })}
            />
          </div>
        </div>
      )}
    </section>
  );
}
