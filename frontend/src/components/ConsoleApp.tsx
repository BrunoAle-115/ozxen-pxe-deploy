import React, { useEffect, useMemo, useState } from 'react';
import { JSONUIProvider, Renderer } from '@json-render/react';
import { telemetryRegistry } from '../lib/catalog';
import UiPeakActionButton from './UiPeakActionButton';

interface Device {
  mac: string;
  serial: string;
  asset_tag: string;
  model: string;
  ram_gb: number;
  phase: string;
  image_profile: string;
  burnin_started_at: string;
  burnin_finished_at: string;
  burnin_progress_pct: number;
  burnin_log: string;
  burnin_report_json: string;
  kvm_screen: string;
  license_source: string;
  license_key_masked: string;
  license_status: string;
  office_status: string;
  notes: string;
  updated_at: string;
}

interface OemKey {
  id: number;
  edition: string;
  status: string;
  assigned_mac: string;
  assigned_serial: string;
  assigned_at: string;
  last5: string;
}

interface DashboardData {
  devices: Device[];
  keys: OemKey[];
  key_counts: { available: number; assigned: number; activated: number; total: number };
  settings: Record<string, string>;
  server_time: string;
}

const PHASE_LABELS: Record<string, string> = {
  new: 'Detectado PXE',
  burnin_running: 'Fase 1: Burn-in',
  burnin_pass: 'Fase 1: Aprobado',
  burnin_fail: 'Fase 1: Fallo',
  deploying: 'Desplegando',
  audit_running: 'Fase 2: Audit',
  licensed_ready: 'Licenciado (OOBE)',
  error: 'Error',
};

type NavSection = 'overview' | 'kvm' | 'nodes' | 'vault' | 'infra' | 'settings';
type InspectorTab = 'summary' | 'memtest' | 'log';

export default function ConsoleApp() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [section, setSection] = useState<NavSection>('overview');
  const [kvmFilter, setKvmFilter] = useState<string>('all');
  const [kvmZoomMac, setKvmZoomMac] = useState<string | null>(null);
  const [selectedMac, setSelectedMac] = useState<string>('');
  const [inspTab, setInspTab] = useState<InspectorTab>('summary');
  const [search, setSearch] = useState('');
  const [editingTagMac, setEditingTagMac] = useState<string | null>(null);
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [locateNotice, setLocateNotice] = useState<Record<string, boolean>>({});

  // Keys form
  const [keysInput, setKeysInput] = useState('');
  const [importEdition, setImportEdition] = useState('Win11Pro');
  const [importMsg, setImportMsg] = useState('');

  // Settings form
  const [cfg, setCfg] = useState({
    burnin_hours: '12',
    default_profile: 'win11_office',
    auto_sysprep: 'true',
    server_ip: '192.168.1.50',
    server_port: '8080',
    cpu_pl1_mw: '20000',
    cpu_pl2_mw: '20000',
    cpu_tau_sec: '1',
    disable_pxe_after: 'true',
    disable_wol_after: 'true',
  });
  const [cfgLoaded, setCfgLoaded] = useState(false);
  const [cfgMsg, setCfgMsg] = useState('');

  // Infra iPXE preview
  const [ipxePreview, setIpxePreview] = useState('');

  async function fetchDashboard() {
    try {
      const res = await fetch('/api/dashboard');
      if (!res.ok) return;
      const json: DashboardData = await res.json();
      setData(json);
      if (!selectedMac && json.devices.length > 0) {
        setSelectedMac(json.devices[0].mac);
      }
      if (!cfgLoaded && json.settings) {
        setCfg({
          burnin_hours: json.settings.burnin_hours || '12',
          default_profile: json.settings.default_profile || 'win11_office',
          auto_sysprep: json.settings.auto_sysprep || 'true',
          server_ip: json.settings.server_ip || '',
          server_port: json.settings.server_port || '8080',
          cpu_pl1_mw: json.settings.cpu_pl1_mw || '20000',
          cpu_pl2_mw: json.settings.cpu_pl2_mw || '20000',
          cpu_tau_sec: json.settings.cpu_tau_sec || '1',
          disable_pxe_after: json.settings.disable_pxe_after || 'true',
          disable_wol_after: json.settings.disable_wol_after || 'true',
        });
        setCfgLoaded(true);
      }
    } catch (e) {
      console.error(e);
    }
  }

  useEffect(() => {
    fetchDashboard();
    const timer = setInterval(fetchDashboard, 5000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (section === 'infra') {
      const macParam = selectedMac ? `?mac=${encodeURIComponent(selectedMac)}` : '';
      fetch(`/ipxe/boot.ipxe${macParam}`)
        .then((r) => r.text())
        .then(setIpxePreview)
        .catch(() => setIpxePreview('Error cargando script iPXE'));
    }
  }, [section, selectedMac]);

  const devices = data?.devices || [];
  const keys = data?.keys || [];
  const keyCounts = data?.key_counts || { available: 0, assigned: 0, activated: 0, total: 0 };

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter(
      (d) =>
        (d.asset_tag || '').toLowerCase().includes(q) ||
        (d.serial || '').toLowerCase().includes(q) ||
        (d.mac || '').toLowerCase().includes(q) ||
        (d.model || '').toLowerCase().includes(q)
    );
  }, [devices, search]);

  const selectedDevice = useMemo(
    () => devices.find((d) => d.mac === selectedMac) || filteredDevices[0] || null,
    [devices, filteredDevices, selectedMac]
  );

  const telemetrySpec = useMemo(() => {
    const countPhase = (p: string) => devices.filter((d) => d.phase === p).length;
    const reservedCount = keys.filter((k) => k.status === 'reserved').length;

    return {
      root: 'grid',
      elements: {
        grid: {
          type: 'ConsoleGrid',
          props: {},
          children: ['pipelineChart', 'licenseChart'],
        },
        pipelineChart: {
          type: 'TelemetryBarChart',
          props: {
            title: 'Telemetría del Pipeline PXE',
            subtitle: 'json-render / estado en tiempo real',
            items: [
              { label: 'Detectados PXE', value: countPhase('new'), colorVar: 'info' },
              { label: 'Fase 1: Burn-in 12h', value: countPhase('burnin_running'), colorVar: 'warn' },
              { label: 'Burn-in Aprobado', value: countPhase('burnin_pass'), colorVar: 'accent' },
              { label: 'Fase 2: Audit Mode', value: countPhase('audit_running') + countPhase('deploying'), colorVar: 'info' },
              { label: 'Licenciado (OOBE)', value: countPhase('licensed_ready'), colorVar: 'ok' },
              { label: 'Errores / Fallos', value: countPhase('burnin_fail') + countPhase('error'), colorVar: 'err' },
            ],
          },
        },
        licenseChart: {
          type: 'TelemetryDonutChart',
          props: {
            title: 'Bóveda de Licencias OEM',
            subtitle: 'Asignación por Sticker / Serial',
            totalLabel: 'Claves',
            slices: [
              { label: 'Libres (Pool)', value: keyCounts.available, colorVar: 'info' },
              { label: 'Reservadas (Sticker)', value: reservedCount, colorVar: 'warn' },
              { label: 'Asignadas', value: keyCounts.assigned, colorVar: 'accent' },
              { label: 'Activadas 100%', value: keyCounts.activated, colorVar: 'ok' },
            ],
          },
        },
      },
    };
  }, [devices, keys, keyCounts]);

  async function saveAssetTag(mac: string, value: string) {
    setEditingTagMac(null);
    await fetch(`/api/devices/${encodeURIComponent(mac)}/asset-tag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset_tag: value }),
    });
    fetchDashboard();
  }

  async function locateLed(mac: string) {
    await fetch(`/api/devices/${encodeURIComponent(mac)}/locate`, { method: 'POST' });
    setLocateNotice((prev) => ({ ...prev, [mac]: true }));
    setTimeout(() => setLocateNotice((prev) => ({ ...prev, [mac]: false })), 3000);
  }

  async function changeProfile(mac: string, image_profile: string) {
    await fetch(`/api/devices/${encodeURIComponent(mac)}/profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_profile }),
    });
    fetchDashboard();
  }

  async function resetDevice(mac: string) {
    await fetch(`/api/devices/${encodeURIComponent(mac)}/reset`, { method: 'POST' });
    fetchDashboard();
  }

  async function deleteDevice(mac: string) {
    await fetch(`/api/devices/${encodeURIComponent(mac)}`, { method: 'DELETE' });
    if (selectedMac === mac) setSelectedMac('');
    fetchDashboard();
  }

  async function importKeys() {
    if (!keysInput.trim()) {
      setImportMsg('Ingresa al menos una clave.');
      throw new Error('Sin claves');
    }
    const res = await fetch('/api/keys/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys_text: keysInput, edition: importEdition }),
    });
    if (!res.ok) throw new Error('Error importando');
    const r = await res.json();
    setImportMsg(`Importadas: ${r.added}, omitidas: ${r.skipped}`);
    setKeysInput('');
    fetchDashboard();
  }

  async function deleteKey(id: number) {
    await fetch(`/api/keys/${id}`, { method: 'DELETE' });
    fetchDashboard();
  }

  async function saveSettings() {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    if (!res.ok) {
      setCfgMsg('Error al guardar.');
      throw new Error('Save failed');
    }
    setCfgMsg('Configuración guardada.');
    setTimeout(() => setCfgMsg(''), 3000);
  }

  const memtestRows = useMemo(() => {
    if (!selectedDevice?.burnin_report_json) return [];
    try {
      return JSON.parse(selectedDevice.burnin_report_json) as Array<{ name: string; detail: string; status: string }>;
    } catch {
      return [];
    }
  }, [selectedDevice]);

  return (
    <div className="console-shell">
      {/* TOP CONSOLE BAR */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-plate">
            <img src="/ozxen-logo.png" alt="OZXEN By EXACT" />
          </div>
          <div className="breadcrumb">
            <span>ozxen-pxe-cluster</span>
            <span>/</span>
            <strong>pxe-node-01</strong>
            <span className="muted mono">({cfg.server_ip}:{cfg.server_port})</span>
          </div>
        </div>
        <div className="topbar-right">
          <input
            type="search"
            placeholder="Filtrar sticker, serie o MAC..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: '220px' }}
          />
          <a href="/api/export.csv" className="btn">Exportar CSV</a>
          <span className="muted mono">{data?.server_time || '--'}</span>
        </div>
      </header>

      {/* LEFT SIDEBAR NAVIGATION (Proxmox / AWS style) */}
      <aside className="sidebar" aria-label="Navegación de consola">
        <div className="nav-section-label">Operación</div>
        <button type="button" className={`nav-item ${section === 'overview' ? 'active' : ''}`} onClick={() => setSection('overview')}>
          <span>Resumen y Telemetría</span>
          <span className="nav-count">{devices.length}</span>
        </button>
        <button type="button" className={`nav-item ${section === 'kvm' ? 'active' : ''}`} onClick={() => setSection('kvm')}>
          <span>Monitor KVM</span>
          <span className="nav-count">{devices.filter((d) => d.phase === 'burnin_running').length}</span>
        </button>
        <button type="button" className={`nav-item ${section === 'nodes' ? 'active' : ''}`} onClick={() => setSection('nodes')}>
          <span>Nodos y Cola PXE</span>
          <span className="nav-count">{devices.filter((d) => d.phase === 'licensed_ready').length}/{devices.length}</span>
        </button>

        <div className="nav-section-label">Recursos</div>
        <button type="button" className={`nav-item ${section === 'vault' ? 'active' : ''}`} onClick={() => setSection('vault')}>
          <span>Bóveda de Licencias</span>
          <span className="nav-count">{keyCounts.available}</span>
        </button>
        <button type="button" className={`nav-item ${section === 'infra' ? 'active' : ''}`} onClick={() => setSection('infra')}>
          <span>Infraestructura PXE</span>
        </button>
        <button type="button" className={`nav-item ${section === 'settings' ? 'active' : ''}`} onClick={() => setSection('settings')}>
          <span>Configuración</span>
        </button>
      </aside>

      {/* MAIN WORKSPACE */}
      <main className="workspace">
        {/* SUMMARY STRIP */}
        <section className="summary-strip" aria-label="Indicadores del clúster">
          <div className="summary-cell">
            <div className="s-label">Total equipos</div>
            <div className="s-val">{devices.length}</div>
          </div>
          <div className="summary-cell">
            <div className="s-label">Burn-in 12h activo</div>
            <div className="s-val c-warn">{devices.filter((d) => d.phase === 'burnin_running').length}</div>
          </div>
          <div className="summary-cell">
            <div className="s-label">Burn-in aprobado</div>
            <div className="s-val c-info">{devices.filter((d) => d.phase === 'burnin_pass').length}</div>
          </div>
          <div className="summary-cell">
            <div className="s-label">Listos (OOBE)</div>
            <div className="s-val c-ok">{devices.filter((d) => d.phase === 'licensed_ready').length}</div>
          </div>
          <div className="summary-cell">
            <div className="s-label">Claves OEM libres</div>
            <div className="s-val">{keyCounts.available}</div>
          </div>
        </section>

        {/* SECTION: OVERVIEW (json-render Charts + Quick Queue) */}
        {section === 'overview' && (
          <>
            <JSONUIProvider registry={telemetryRegistry}>
              <Renderer spec={telemetrySpec} registry={telemetryRegistry} />
            </JSONUIProvider>

            <div className="console-panel">
              <div className="panel-bar">
                <h2>Últimos equipos en línea</h2>
                <button type="button" className="btn" onClick={() => setSection('nodes')}>
                  Abrir cola completa
                </button>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Sticker / Serie BIOS</th>
                      <th>MAC</th>
                      <th>Estado</th>
                      <th>Progreso</th>
                      <th>Licencia OEM</th>
                      <th>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDevices.slice(0, 8).map((d) => (
                      <tr
                        key={d.mac}
                        className={selectedDevice?.mac === d.mac ? 'selected' : ''}
                        onClick={() => {
                          setSelectedMac(d.mac);
                          setSection('nodes');
                        }}
                      >
                        <td>
                          <strong className="mono">{d.asset_tag || 'SIN-STICKER'}</strong>
                          <div className="muted mono">BIOS: {d.serial || 'N/A'}</div>
                        </td>
                        <td className="mono">{d.mac}</td>
                        <td><span className={`badge b-${d.phase}`}>{PHASE_LABELS[d.phase] || d.phase}</span></td>
                        <td className="mono">{d.burnin_progress_pct || 0}%</td>
                        <td className="mono">{d.license_key_masked || '-'}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className="toolbar">
                            <button type="button" className="btn" onClick={() => locateLed(d.mac)}>
                              {locateNotice[d.mac] ? 'LED 30s...' : 'Localizar LED'}
                            </button>
                            <a className="btn" href={`/api/report/${encodeURIComponent(d.mac)}`} target="_blank">Informe</a>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredDevices.length === 0 && (
                      <tr><td colspan={6} className="muted">Sin equipos registrados aún.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* SECTION: MONITOR KVM MULTIVISTA */}
        {section === 'kvm' && (
          <>
            <div className="console-panel">
              <div className="panel-bar">
                <h2>Monitor KVM en vivo (Consola VGA / Estado por equipo)</h2>
                <div className="toolbar">
                  {[
                    ['all', 'Todos'],
                    ['burnin_running', 'Fase 1: Burn-in'],
                    ['burnin_pass', 'Aprobados'],
                    ['licensed_ready', 'Listos OOBE'],
                    ['fail', 'Fallos'],
                  ].map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`btn ${kvmFilter === val ? 'btn-primary' : ''}`}
                      onClick={() => setKvmFilter(val)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="kvm-grid">
              {filteredDevices
                .filter((d) => {
                  if (kvmFilter === 'all') return true;
                  if (kvmFilter === 'fail') return d.phase === 'burnin_fail' || d.phase === 'error';
                  return d.phase === kvmFilter;
                })
                .map((d) => {
                  const tileCls =
                    d.phase === 'licensed_ready'
                      ? 'is-ready'
                      : d.phase === 'burnin_fail' || d.phase === 'error'
                      ? 'is-fail'
                      : d.phase === 'burnin_running'
                      ? 'is-burnin'
                      : '';
                  const screenTxt =
                    d.kvm_screen ||
                    d.burnin_log ||
                    `OZXEN PXE NODE\nMAC: ${d.mac}\nSerial: ${d.serial || 'N/A'}\nEstado: ${PHASE_LABELS[d.phase] || d.phase}\nEsperando telemetría de consola...`;
                  return (
                    <div key={d.mac} className={`kvm-tile ${tileCls}`}>
                      <div className="kvm-head">
                        <div>
                          <strong className="mono">{d.asset_tag || d.serial || d.mac}</strong>
                          <div className="muted mono">{d.mac} ({d.ram_gb || 0} GB)</div>
                        </div>
                        <span className={`badge b-${d.phase}`}>{PHASE_LABELS[d.phase] || d.phase}</span>
                      </div>
                      <pre className="kvm-screen">{screenTxt}</pre>
                      <div className="kvm-foot">
                        <span className="muted mono">Progreso: {d.burnin_progress_pct || 0}%</span>
                        <div className="toolbar">
                          <button type="button" className="btn" onClick={() => setKvmZoomMac(d.mac)}>Ampliar KVM</button>
                          <button type="button" className="btn" onClick={() => locateLed(d.mac)}>
                            {locateNotice[d.mac] ? 'LED 30s...' : 'Localizar LED'}
                          </button>
                          <a className="btn" href={`/api/report/${encodeURIComponent(d.mac)}`} target="_blank">Informe</a>
                        </div>
                      </div>
                    </div>
                  );
                })}
              {filteredDevices.length === 0 && (
                <div className="console-panel">
                  <div className="panel-body muted">No hay equipos conectados para mostrar en el Monitor KVM.</div>
                </div>
              )}
            </div>
          </>
        )}

        {/* SECTION: NODES & INSPECTOR (Proxmox-style split view) */}
        {section === 'nodes' && (
          <>
            <div className="console-panel">
              <div className="panel-bar">
                <h2>Cola de equipos PXE (clic en fila para inspeccionar)</h2>
                <span className="muted">Escanea el sticker con pistola USB y presiona Enter</span>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Sticker (Pistola) / BIOS</th>
                      <th>MAC y Hardware</th>
                      <th>Estado</th>
                      <th>Burn-in</th>
                      <th>Perfil Imagen</th>
                      <th>Licencia OEM</th>
                      <th>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDevices.map((d) => {
                      const pct = Math.max(0, Math.min(100, Number(d.burnin_progress_pct || 0)));
                      const val = editingTagMac === d.mac ? (tagDrafts[d.mac] ?? d.asset_tag ?? '') : (d.asset_tag ?? '');
                      return (
                        <tr
                          key={d.mac}
                          className={selectedDevice?.mac === d.mac ? 'selected' : ''}
                          onClick={() => setSelectedMac(d.mac)}
                        >
                          <td onClick={(e) => e.stopPropagation()}>
                            <input
                              type="text"
                              className="mono"
                              value={val}
                              placeholder="Escanear sticker..."
                              aria-label={`Sticker para ${d.mac}`}
                              style={{ width: '150px', marginBottom: '3px' }}
                              onFocus={() => {
                                setEditingTagMac(d.mac);
                                setTagDrafts((p) => ({ ...p, [d.mac]: d.asset_tag || '' }));
                              }}
                              onChange={(e) => setTagDrafts((p) => ({ ...p, [d.mac]: e.target.value }))}
                              onBlur={(e) => saveAssetTag(d.mac, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              }}
                            />
                            <div className="muted mono">BIOS: {d.serial || 'N/A'}</div>
                          </td>
                          <td>
                            <div className="mono">{d.mac}</div>
                            <div className="muted">{d.model || 'Equipo'} {d.ram_gb ? `(${d.ram_gb} GB)` : ''}</div>
                          </td>
                          <td><span className={`badge b-${d.phase}`}>{PHASE_LABELS[d.phase] || d.phase}</span></td>
                          <td>
                            <div className="progress-track">
                              <div className="progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
                            </div>
                            <span className="mono">{pct}%</span>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <select value={d.image_profile} onChange={(e) => changeProfile(d.mac, e.target.value)}>
                              <option value="win11_office">Win11 + Office</option>
                              <option value="win11_no_office">Win11 sin Office</option>
                            </select>
                          </td>
                          <td>
                            <div className="mono">{d.license_key_masked || '-'}</div>
                            <div className="muted">{d.license_source || ''} {d.license_status || ''}</div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div className="toolbar">
                              <button type="button" className="btn" onClick={() => locateLed(d.mac)}>
                                {locateNotice[d.mac] ? 'LED 30s...' : 'Localizar LED'}
                              </button>
                              <a className="btn" href={`/api/report/${encodeURIComponent(d.mac)}`} target="_blank">Informe</a>
                              <button type="button" className="btn" onClick={() => resetDevice(d.mac)}>Reset</button>
                              <button type="button" className="btn btn-danger" onClick={() => deleteDevice(d.mac)}>Eliminar</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredDevices.length === 0 && (
                      <tr><td colSpan={7} className="muted">Sin equipos coincidentes.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* PROXMOX BOTTOM RESOURCE INSPECTOR */}
            {selectedDevice && (
              <div className="console-panel">
                <div className="panel-bar">
                  <h2>Inspector de nodo: {selectedDevice.asset_tag || selectedDevice.serial || selectedDevice.mac}</h2>
                  <div className="toolbar">
                    <button type="button" className="btn btn-primary" onClick={() => locateLed(selectedDevice.mac)}>
                      {locateNotice[selectedDevice.mac] ? 'Parpadeando LED RJ45...' : 'Localizar LED (30s)'}
                    </button>
                    <a className="btn" href={`/api/report/${encodeURIComponent(selectedDevice.mac)}`} target="_blank">
                      Abrir Informe Imprimible
                    </a>
                  </div>
                </div>
                <div className="inspector-tabs">
                  <button type="button" className={`insp-tab ${inspTab === 'summary' ? 'active' : ''}`} onClick={() => setInspTab('summary')}>
                    Resumen y Licenciamiento
                  </button>
                  <button type="button" className={`insp-tab ${inspTab === 'memtest' ? 'active' : ''}`} onClick={() => setInspTab('memtest')}>
                    Pruebas MemTest ({memtestRows.length})
                  </button>
                  <button type="button" className={`insp-tab ${inspTab === 'log' ? 'active' : ''}`} onClick={() => setInspTab('log')}>
                    Consola / Log
                  </button>
                </div>
                <div className="panel-body">
                  {inspTab === 'summary' && (
                    <div className="kv-grid">
                      <div className="kv-item"><div className="k">Sticker Inventario</div><div className="v mono">{selectedDevice.asset_tag || 'Sin asignar'}</div></div>
                      <div className="kv-item"><div className="k">Serial BIOS</div><div className="v mono">{selectedDevice.serial || 'N/A'}</div></div>
                      <div className="kv-item"><div className="k">MAC Address</div><div className="v mono">{selectedDevice.mac}</div></div>
                      <div className="kv-item"><div className="k">Modelo / RAM</div><div className="v">{selectedDevice.model || 'Equipo'} ({selectedDevice.ram_gb} GB)</div></div>
                      <div className="kv-item"><div className="k">Burn-in Inicio / Fin</div><div className="v mono">{selectedDevice.burnin_started_at || '-'} / {selectedDevice.burnin_finished_at || '-'}</div></div>
                      <div className="kv-item"><div className="k">Licencia OEM</div><div className="v mono">{selectedDevice.license_key_masked || '-'} ({selectedDevice.license_source || '-'})</div></div>
                      <div className="kv-item"><div className="k">Estado Activación</div><div className="v">{selectedDevice.license_status || '-'}</div></div>
                      <div className="kv-item"><div className="k">Office</div><div className="v">{selectedDevice.office_status || '-'}</div></div>
                    </div>
                  )}

                  {inspTab === 'memtest' && (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr><th>Prueba</th><th>Detalle</th><th>Resultado</th></tr>
                        </thead>
                        <tbody>
                          {memtestRows.map((t, idx) => (
                            <tr key={idx}>
                              <td><strong>{t.name}</strong></td>
                              <td className="mono">{t.detail}</td>
                              <td><span className={`badge ${t.status === 'PASS' ? 'b-licensed_ready' : 'b-error'}`}>{t.status}</span></td>
                            </tr>
                          ))}
                          {memtestRows.length === 0 && (
                            <tr><td colSpan={3} className="muted">Aún no hay resultados MemTest registrados para este equipo.</td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {inspTab === 'log' && (
                    <pre className="console-log">
                      {(selectedDevice.burnin_log || 'Sin log registrado.') + (selectedDevice.notes ? `\n\nNotas: ${selectedDevice.notes}` : '')}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {/* SECTION: OEM LICENSE VAULT */}
        {section === 'vault' && (
          <div className="form-grid-2">
            <div className="console-panel">
              <div className="panel-bar"><h2>Importar claves OEM</h2></div>
              <div className="panel-body">
                <p className="muted" style={{ marginBottom: '10px' }}>
                  Pre-asignada por Sticker o Serial: <span className="mono">STICKER,CLAVE</span> o <span className="mono">SERIAL,CLAVE,Win11Pro</span><br />
                  Pool libre: <span className="mono">XXXXX-XXXXX-XXXXX-XXXXX-XXXXX</span>
                </p>
                <div className="field">
                  <label htmlFor="importEdition">Edición por defecto</label>
                  <select id="importEdition" value={importEdition} onChange={(e) => setImportEdition(e.target.value)}>
                    <option value="Win11Pro">Windows 11 Pro (OEM)</option>
                    <option value="Win11Home">Windows 11 Home (OEM)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="keysInput">Listado (una por línea)</label>
                  <textarea
                    id="keysInput"
                    value={keysInput}
                    onChange={(e) => setKeysInput(e.target.value)}
                    placeholder="INV-OZXEN-0042,XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
                  />
                </div>
                <div className="toolbar">
                  <UiPeakActionButton
                    idleText="Importar a bóveda"
                    loadingText="Importando"
                    successText="Importado"
                    onAction={importKeys}
                  />
                  {importMsg && <span className="muted">{importMsg}</span>}
                </div>
              </div>
            </div>

            <div className="console-panel">
              <div className="panel-bar">
                <h2>Inventario de claves ({keyCounts.total})</h2>
                <span className="muted">{keyCounts.available} libres, {keyCounts.activated} activadas</span>
              </div>
              <div className="table-wrap" style={{ maxHeight: '420px', overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Terminación</th>
                      <th>Sticker / Serie</th>
                      <th>Edición</th>
                      <th>Estado</th>
                      <th>MAC</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {keys.map((k) => (
                      <tr key={k.id}>
                        <td className="mono">*****-{k.last5}</td>
                        <td className="mono">{k.assigned_serial || '-'}</td>
                        <td>{k.edition}</td>
                        <td><span className={`badge ${k.status === 'available' ? 'b-burnin_pass' : k.status === 'activated' ? 'b-licensed_ready' : 'b-burnin_running'}`}>{k.status}</span></td>
                        <td className="mono">{k.assigned_mac || '-'}</td>
                        <td>
                          {(k.status === 'available' || k.status === 'reserved') && (
                            <button type="button" className="btn btn-danger" onClick={() => deleteKey(k.id)}>Eliminar</button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {keys.length === 0 && (
                      <tr><td colSpan={6} className="muted">Sin claves cargadas.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* SECTION: INFRAESTRUCTURA PXE */}
        {section === 'infra' && (
          <div className="console-panel">
            <div className="panel-bar">
              <h2>Script iPXE dinámico generado para {selectedDevice?.mac || 'cliente nuevo'}</h2>
              <span className="muted">ProxyDHCP (UDP 67/4011) + TFTP (UDP 69) + HTTP (8080)</span>
            </div>
            <div className="panel-body">
              <pre className="console-log" style={{ maxHeight: '380px' }}>{ipxePreview || 'Cargando...'}</pre>
            </div>
          </div>
        )}

        {/* SECTION: SETTINGS */}
        {section === 'settings' && (
          <div className="console-panel">
            <div className="panel-bar"><h2>Parámetros del clúster PXE</h2></div>
            <div className="panel-body">
              <div className="form-grid-2">
                <div>
                  <div className="field">
                    <label htmlFor="cfgHours">Duración del Burn-in Test (horas)</label>
                    <input id="cfgHours" type="number" step="0.1" min="0.01" value={cfg.burnin_hours} onChange={(e) => setCfg({ ...cfg, burnin_hours: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="cfgProfile">Perfil de imagen por defecto</label>
                    <select id="cfgProfile" value={cfg.default_profile} onChange={(e) => setCfg({ ...cfg, default_profile: e.target.value })}>
                      <option value="win11_office">Windows 11 26H2 + Office 2024 LTSC</option>
                      <option value="win11_no_office">Windows 11 26H2 sin Office</option>
                    </select>
                  </div>
                </div>
                <div>
                  <div className="field">
                    <label htmlFor="cfgSysprep">Sellado Sysprep /oobe /shutdown al verificar licencia</label>
                    <select id="cfgSysprep" value={cfg.auto_sysprep} onChange={(e) => setCfg({ ...cfg, auto_sysprep: e.target.value })}>
                      <option value="true">Sí, apagar en pantalla inicial de país</option>
                      <option value="false">No, mantener en Audit Mode para revisión</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="cfgIp">IP y puerto del servidor PXE</label>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <input id="cfgIp" value={cfg.server_ip} onChange={(e) => setCfg({ ...cfg, server_ip: e.target.value })} style={{ flex: 2 }} />
                      <input id="cfgPort" value={cfg.server_port} onChange={(e) => setCfg({ ...cfg, server_port: e.target.value })} style={{ flex: 1 }} />
                    </div>
                  </div>
                </div>
              </div>

              <h3 style={{ fontSize: '0.9rem', fontWeight: 600, margin: '14px 0 10px', paddingTop: '12px', borderTop: '1px solid var(--border)' }}>
                Política post-instalación BIOS y bloqueo de red (antes de Sysprep OOBE)
              </h3>
              <div className="form-grid-2">
                <div>
                  <div className="field">
                    <label htmlFor="cfgPl1">Override CPU Power Limit 1 (mW: ej. 20000 = 20W)</label>
                    <input id="cfgPl1" type="number" value={cfg.cpu_pl1_mw} onChange={(e) => setCfg({ ...cfg, cpu_pl1_mw: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="cfgPl2">Override CPU Power Limit 2 (mW: ej. 20000 = 20W)</label>
                    <input id="cfgPl2" type="number" value={cfg.cpu_pl2_mw} onChange={(e) => setCfg({ ...cfg, cpu_pl2_mw: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="cfgTau">CPU Time Window (segundos: ej. 1)</label>
                    <input id="cfgTau" type="number" value={cfg.cpu_tau_sec} onChange={(e) => setCfg({ ...cfg, cpu_tau_sec: e.target.value })} />
                  </div>
                </div>
                <div>
                  <div className="field">
                    <label htmlFor="cfgDisablePxe">Desactivar arranque PXE por red al finalizar</label>
                    <select id="cfgDisablePxe" value={cfg.disable_pxe_after} onChange={(e) => setCfg({ ...cfg, disable_pxe_after: e.target.value })}>
                      <option value="true">Sí (deshabilitar PXE + priorizar Windows Boot Manager)</option>
                      <option value="false">No</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="cfgDisableWol">Desactivar Wake-on-LAN (NIC + BIOS) al finalizar</label>
                    <select id="cfgDisableWol" value={cfg.disable_wol_after} onChange={(e) => setCfg({ ...cfg, disable_wol_after: e.target.value })}>
                      <option value="true">Sí (deshabilitar Magic Packet / WoL)</option>
                      <option value="false">No</option>
                    </select>
                  </div>
                </div>
              </div>
              <div className="toolbar" style={{ marginTop: '8px' }}>
                <UiPeakActionButton
                  id="btnSaveSettings"
                  idleText="Guardar configuración"
                  loadingText="Guardando"
                  successText="Guardado"
                  onAction={saveSettings}
                />
                {cfgMsg && <span className="muted">{cfgMsg}</span>}
              </div>
            </div>
          </div>
        )}
      </main>

      {kvmZoomMac && (() => {
        const kd = devices.find((x) => x.mac === kvmZoomMac);
        if (!kd) return null;
        return (
          <div className="kvm-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setKvmZoomMac(null); }}>
            <div className="kvm-modal-box">
              <div className="panel-bar">
                <h2>KVM Consola: {kd.asset_tag || kd.serial || kd.mac} ({kd.mac})</h2>
                <div className="toolbar">
                  <span className={`badge b-${kd.phase}`}>{PHASE_LABELS[kd.phase] || kd.phase}</span>
                  <button type="button" className="btn" onClick={() => setKvmZoomMac(null)}>Cerrar</button>
                </div>
              </div>
              <pre className="kvm-modal-screen">{kd.kvm_screen || kd.burnin_log || 'Sin captura de consola.'}</pre>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
