import React from 'react';
import { defineCatalog } from '@json-render/core';
import { defineRegistry, schema } from '@json-render/react';
import { z } from 'zod';

/**
 * Catalogo estricto de componentes de telemetria con @json-render/core + Zod
 */
export const telemetryCatalog = defineCatalog(schema, {
  components: {
    ConsoleGrid: {
      description: 'Grid contenedor de 2 columnas para graficos de telemetria',
      props: z.object({}),
    },
    TelemetryBarChart: {
      description: 'Grafico de barras estilo AWS CloudWatch / Proxmox para estados del pipeline',
      props: z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        items: z.array(
          z.object({
            label: z.string(),
            value: z.number(),
            colorVar: z.enum(['accent', 'ok', 'warn', 'err', 'info']),
          })
        ),
      }),
    },
    TelemetryDonutChart: {
      description: 'Grafico circular de distribucion para inventario de licencias OEM',
      props: z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        totalLabel: z.string(),
        slices: z.array(
          z.object({
            label: z.string(),
            value: z.number(),
            colorVar: z.enum(['accent', 'ok', 'warn', 'err', 'info']),
          })
        ),
      }),
    },
  },
});

const COLOR_MAP: Record<string, string> = {
  accent: 'var(--accent)',
  ok: 'var(--ok)',
  warn: 'var(--warn)',
  err: 'var(--err)',
  info: 'var(--info)',
};

export const { registry: telemetryRegistry } = defineRegistry(telemetryCatalog, {
  components: {
    ConsoleGrid: ({ children }) => <div className="chart-grid">{children}</div>,

    TelemetryBarChart: ({ props }) => {
      const maxVal = Math.max(1, ...props.items.map((i) => i.value));
      return (
        <div className="console-panel">
          <div className="panel-bar">
            <h2>{props.title}</h2>
            {props.subtitle && <span className="muted">{props.subtitle}</span>}
          </div>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {props.items.map((item) => {
              const pct = Math.round((item.value / maxVal) * 100);
              return (
                <div key={item.label} style={{ display: 'grid', gridTemplateColumns: '150px minmax(0, 1fr) 44px', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {item.label}
                  </span>
                  <div style={{ height: '14px', background: 'var(--bg-root)', border: '1px solid var(--border)', borderRadius: '2px', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        background: COLOR_MAP[item.colorVar] || 'var(--accent)',
                        transformOrigin: 'left center',
                        transform: `scaleX(${pct / 100})`,
                        transition: 'transform 0.25s ease',
                      }}
                    />
                  </div>
                  <span className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>
                    {item.value}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      );
    },

    TelemetryDonutChart: ({ props }) => {
      const total = props.slices.reduce((acc, s) => acc + s.value, 0);
      const radius = 44;
      const circumference = 2 * Math.PI * radius;
      let offsetAcc = 0;

      return (
        <div className="console-panel">
          <div className="panel-bar">
            <h2>{props.title}</h2>
            {props.subtitle && <span className="muted">{props.subtitle}</span>}
          </div>
          <div className="panel-body" style={{ display: 'flex', alignItems: 'center', gap: '20px', flexWrap: 'wrap' }}>
            <svg width="116" height="116" viewBox="0 0 116 116" role="img" aria-label={props.title}>
              <circle cx="58" cy="58" r={radius} fill="none" stroke="var(--bg-root)" strokeWidth="14" />
              {total > 0 &&
                props.slices.map((slice) => {
                  const frac = slice.value / total;
                  const dash = frac * circumference;
                  const gap = circumference - dash;
                  const rot = (offsetAcc / total) * 360 - 90;
                  offsetAcc += slice.value;
                  return (
                    <circle
                      key={slice.label}
                      cx="58"
                      cy="58"
                      r={radius}
                      fill="none"
                      stroke={COLOR_MAP[slice.colorVar] || 'var(--accent)'}
                      strokeWidth="14"
                      strokeDasharray={`${dash} ${gap}`}
                      transform={`rotate(${rot} 58 58)`}
                    />
                  );
                })}
              <text x="58" y="55" textAnchor="middle" fill="var(--text)" fontSize="18" fontWeight="700" fontFamily="var(--font-mono)">
                {total}
              </text>
              <text x="58" y="71" textAnchor="middle" fill="var(--text-muted)" fontSize="10">
                {props.totalLabel}
              </text>
            </svg>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minWidth: '140px' }}>
              {props.slices.map((slice) => (
                <div key={slice.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)' }}>
                    <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: COLOR_MAP[slice.colorVar] || 'var(--accent)', display: 'inline-block' }} />
                    {slice.label}
                  </span>
                  <strong className="mono">{slice.value}</strong>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    },
  },
});
