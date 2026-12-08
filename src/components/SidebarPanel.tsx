import React, { useEffect, useState } from 'react';
import {
  Camera,
  Car,
  CloudRain,
  Crosshair,
  Eye,
  FlaskConical,
  FolderArchive,
  Gauge,
  Keyboard,
  LayoutGrid,
  MapPin,
  RotateCcw,
  Settings,
  ShieldAlert,
  Shuffle,
  Siren,
  TriangleAlert,
  Users,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { KeybindActionId, LoadedJsonAssets } from '../assets/assetTypes';
import { hudLayoutStore, HudWidgetId, useHudLayout } from '../sim/hudLayout';
import {
  formatKeyCode,
  KEYBIND_ACTIONS,
  keybindStore,
  useKeybinds,
} from '../sim/keybinds';
import { HudEditableFrame } from './HudEditableFrame';
import { DraggableResizableWindow } from './DraggableResizableWindow';
import {
  BackupMode,
  CameraMode,
  DrivingMode,
  LightbarStage,
  SimSnapshot,
  SirenPattern,
  UnitStatus,
  WeatherCondition,
} from '../sim/types';
import { AssetManagerPane } from './AssetManagerPane';
import { DevToolsPane, DevToolsPaneProps } from './DevToolsPane';

export type SidebarPaneId =
  | 'units'
  | 'dispatch'
  | 'world'
  | 'settings'
  | 'assets'
  | 'devtools';

export interface SidebarPanelProps {
  snapshot: SimSnapshot;
  openPanes: SidebarPaneId[];
  minimizedPanes: Partial<Record<SidebarPaneId, boolean>>;
  loadedAssets: LoadedJsonAssets | null;
  assetBusy: boolean;
  onTogglePane: (pane: SidebarPaneId) => void;
  onClosePane: (pane: SidebarPaneId) => void;
  onToggleMinimizePane: (pane: SidebarPaneId) => void;
  onFocusPane: (pane: SidebarPaneId) => void;
  onSelectUnit: (id: string) => void;
  onSelectOfficer?: (id: string) => void;
  onSetUnitBaseColor: (unitId: string, colorHex: number) => void;
  onSetLightbarById: (lightbarId: string) => void;
  onSetUnitLightbarStage: (unitId: string, stage: LightbarStage) => void;
  onResetUnitLightbarAuto: (unitId: string) => void;
  onSetFleetLightbarStage: (stage: LightbarStage | null) => void;
  onToggleUnitTakedowns: (unitId: string) => void;
  onToggleUnitAlleyLights: (unitId: string) => void;
  onToggleUnitTrafficAdvisor: (unitId: string) => void;
  onSetSirenPattern: (pattern: SirenPattern) => void;
  onSetDrivingMode: (mode: DrivingMode) => void;
  onSetBackupMode: (mode: BackupMode) => void;
  onRequestBackup: (crimeId?: string) => void;
  onDeployNailMat: () => void;
  onSetWeather: (weather: WeatherCondition) => void;
  onSwitchMap: (mapId: string) => void;
  onSetCameraMode: (mode: CameraMode) => void;
  onResetCamera: () => void;
  onSetCrimeProbability: (prob: number) => void;
  onSetCowardiceLevel: (level: number) => void;
  onTriggerCrime: () => void;
  onTriggerPursuit: () => void;
  onToggleMount: () => void;
  onToggleAudio: () => void;
  onSetAudioVolume: (volume: number) => void;
  onToggleSimSpeed: () => void;
  onSetDebrisObstacles: (enabled: boolean) => void;
  onSetCrashIntensity: (intensity: number) => void;
  onSetMaxPhysicsParts: (limit: number) => void;
  onLoadZipPack: (file: File) => void;
  onExportZipPack: () => void;
  onExportSmpkPack?: () => void;
  onReloadDefaultPack: () => void;
  onOpenErrorDialog: () => void;
  onOpenValidator: () => void;
  devTools: DevToolsPaneProps;
}

const STATUS_LABELS: Record<UnitStatus, string> = {
  [UnitStatus.AtStation]: 'Station',
  [UnitStatus.Responding]: 'Code 3',
  [UnitStatus.Pursuing]: 'Pursuit',
  [UnitStatus.DeployingSpikes]: 'Spikes',
  [UnitStatus.Dismounting]: 'Dismount',
  [UnitStatus.Engaging]: 'Engaging',
  [UnitStatus.Mounting]: 'Mounting',
  [UnitStatus.Retreating]: 'Retreating',
  [UnitStatus.Returning]: 'Returning',
};

const PANE_META: Record<
  SidebarPaneId,
  {
    title: string;
    icon: React.ReactNode;
    defaultPos: { x: number; y: number };
    defaultSize: { w: number; h: number };
    minSize: { w: number; h: number };
  }
> = {
  units: {
    title: 'Police Roster',
    icon: <Car className="h-4 w-4" />,
    defaultPos: { x: 56, y: 54 },
    defaultSize: { w: 380, h: 500 },
    minSize: { w: 300, h: 260 },
  },
  dispatch: {
    title: 'Dispatch & Tactics',
    icon: <ShieldAlert className="h-4 w-4" />,
    defaultPos: { x: 96, y: 74 },
    defaultSize: { w: 340, h: 520 },
    minSize: { w: 280, h: 280 },
  },
  world: {
    title: 'Maps & Lightbars',
    icon: <MapPin className="h-4 w-4" />,
    defaultPos: { x: 136, y: 94 },
    defaultSize: { w: 340, h: 500 },
    minSize: { w: 280, h: 260 },
  },
  settings: {
    title: 'Settings & Controls',
    icon: <Settings className="h-4 w-4" />,
    defaultPos: { x: 176, y: 114 },
    defaultSize: { w: 340, h: 430 },
    minSize: { w: 280, h: 260 },
  },
  assets: {
    title: 'Asset Pack V3',
    icon: <FolderArchive className="h-4 w-4" />,
    defaultPos: { x: 216, y: 134 },
    defaultSize: { w: 350, h: 460 },
    minSize: { w: 290, h: 260 },
  },
  devtools: {
    title: 'World & Asset Studio',
    icon: <Wrench className="h-4 w-4" />,
    defaultPos: { x: 56, y: 54 },
    defaultSize: {
      w: typeof window !== 'undefined' ? Math.min(920, window.innerWidth - 80) : 920,
      h: typeof window !== 'undefined' ? Math.min(640, window.innerHeight - 120) : 640,
    },
    minSize: { w: 540, h: 360 },
  },
};

type IngameSettingsTab = 'sim' | 'audio' | 'graphics' | 'keybinds' | 'hud';

export const SidebarPanel: React.FC<SidebarPanelProps> = (props) => {
  const {
    snapshot,
    openPanes,
    minimizedPanes,
    loadedAssets,
    assetBusy,
    onTogglePane,
    onClosePane,
    onToggleMinimizePane,
    onFocusPane,
    onSelectUnit,
    onSelectOfficer,
    onSetUnitBaseColor,
    onSetLightbarById,
    onSetUnitLightbarStage,
    onResetUnitLightbarAuto,
    onSetFleetLightbarStage,
    onToggleUnitTakedowns,
    onToggleUnitAlleyLights,
    onToggleUnitTrafficAdvisor,
    onSetSirenPattern,
    onSetDrivingMode,
    onSetBackupMode,
    onRequestBackup,
    onDeployNailMat,
    onSetWeather,
    onSwitchMap,
    onSetCameraMode,
    onResetCamera,
    onSetCrimeProbability,
    onSetCowardiceLevel,
    onTriggerCrime,
    onTriggerPursuit,
    onToggleMount,
    onToggleAudio,
    onSetAudioVolume,
    onToggleSimSpeed,
    onSetDebrisObstacles,
    onSetCrashIntensity,
    onSetMaxPhysicsParts,
    onLoadZipPack,
    onExportZipPack,
    onExportSmpkPack,
    onReloadDefaultPack,
    onOpenErrorDialog,
    onOpenValidator,
    devTools,
  } = props;

  const [rosterTab, setRosterTab] = useState<'units' | 'officers'>('units');
  const [settingsTab, setSettingsTab] = useState<IngameSettingsTab>('sim');
  const [capturingKeyFor, setCapturingKeyFor] = useState<KeybindActionId | null>(null);
  const hud = useHudLayout();
  const keybinds = useKeybinds();

  useEffect(() => {
    if (!capturingKeyFor) return;
    const onCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== 'Escape') {
        keybindStore.setUserOverride(capturingKeyFor, e.code);
      }
      setCapturingKeyFor(null);
    };
    window.addEventListener('keydown', onCapture, true);
    return () => window.removeEventListener('keydown', onCapture, true);
  }, [capturingKeyFor]);

  const selectedUnit =
    snapshot.units.find((u) => u.id === snapshot.selectedUnitId) ?? snapshot.units[0];
  const selectedOfficer =
    snapshot.officers.find((o) => o.id === snapshot.selectedOfficerId) ??
    snapshot.officers[0];
  const canToggleMount = Boolean(
    selectedUnit &&
      (selectedUnit.mounted ||
        (!selectedUnit.immobilized &&
          (selectedUnit.status === UnitStatus.AtStation ||
            selectedUnit.status === UnitStatus.Dismounting ||
            selectedUnit.status === UnitStatus.Engaging))),
  );
  const hasStandbyUnit = snapshot.units.some(
    (u) =>
      !u.immobilized &&
      (u.status === UnitStatus.AtStation || u.status === UnitStatus.Returning),
  );
  const canRequestBackup =
    hasStandbyUnit &&
    snapshot.activeCrimes.some(
      (c) =>
        c.suspectAlive &&
        (c.custodyState === 'free' || c.custodyState === 'surrendering'),
    );
  const hasActivePursuit = snapshot.activeCrimes.some(
    (c) => c.suspectAlive && c.inVehiclePursuit,
  );
  const hasSpikeCapableUnit = snapshot.units.some(
    (u) =>
      u.mounted &&
      !u.immobilized &&
      u.status !== UnitStatus.DeployingSpikes &&
      (u.status === UnitStatus.AtStation ||
        u.status === UnitStatus.Returning ||
        u.status === UnitStatus.Pursuing),
  );
  const canDeployNailMat = hasActivePursuit && hasSpikeCapableUnit;

  const devDirty = Boolean(
    devTools.state?.dirtyMap ||
      devTools.state?.dirtyModel ||
      devTools.state?.dirtyLightbars ||
      devTools.state?.dirtyMaterials ||
      devTools.state?.dirtyTextures ||
      devTools.state?.dirtyAudio,
  );

  const renderPaneBody = (paneId: SidebarPaneId): React.ReactNode => {
    switch (paneId) {
      case 'units':
        return (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-2 space-y-2">
            <div className="grid grid-cols-2 gap-0.5 border border-zinc-600 bg-zinc-900/70 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setRosterTab('units')}
                className={`py-1 text-[11px] font-medium cursor-pointer rounded-none ${
                  rosterTab === 'units'
                    ? 'bg-zinc-200 text-zinc-900 font-semibold'
                    : 'text-zinc-300 hover:bg-zinc-700/70'
                }`}
              >
                Cop Cars ({snapshot.units.length})
              </button>
              <button
                type="button"
                onClick={() => setRosterTab('officers')}
                className={`py-1 text-[11px] font-medium cursor-pointer rounded-none ${
                  rosterTab === 'officers'
                    ? 'bg-zinc-200 text-zinc-900 font-semibold'
                    : 'text-zinc-300 hover:bg-zinc-700/70'
                }`}
              >
                Cops ({snapshot.officers.length})
              </button>
            </div>

            {rosterTab === 'units' ? (
              <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
                <div className="max-h-56 overflow-y-auto border border-zinc-600 bg-zinc-900/75">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 z-10 bg-zinc-800 text-[10px] uppercase tracking-wider text-zinc-400 border-b border-zinc-600">
                      <tr>
                        <th className="px-1.5 py-1 font-medium">Unit</th>
                        <th className="px-1.5 py-1 font-medium">Type</th>
                        <th className="px-1.5 py-1 font-medium text-right">Crew</th>
                        <th className="px-1.5 py-1 font-medium text-right">Mor</th>
                        <th className="px-1.5 py-1 font-medium text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800 font-mono-tabular">
                      {snapshot.units.map((unit) => {
                        const selected = unit.id === snapshot.selectedUnitId && !snapshot.selectedOfficerId;
                        const statusText =
                          unit.downedOfficers > 0
                            ? `${unit.downedOfficers} KIA`
                            : unit.immobilized && unit.mounted
                            ? 'Disabled'
                            : unit.reversing
                            ? 'Reversing'
                            : unit.fleeingOfficers > 0 && unit.status !== UnitStatus.Retreating
                            ? 'Panicking'
                            : !unit.mounted && unit.freeRoam && !unit.targetCrimeId
                            ? 'Foot Patrol'
                            : STATUS_LABELS[unit.status];

                        return (
                          <tr
                            key={unit.id}
                            onClick={() => onSelectUnit(unit.id)}
                            className={`cursor-pointer transition-colors ${
                              selected
                                ? 'bg-blue-600/90 text-white'
                                : unit.isHeavyUnit
                                ? 'bg-zinc-800/80 text-amber-100 hover:bg-zinc-700'
                                : 'bg-zinc-900/50 text-zinc-100 hover:bg-zinc-700/80'
                            }`}
                          >
                            <td className="px-1.5 py-1 font-sans font-medium whitespace-nowrap">
                              <span>{unit.callsign}</span>
                              {unit.assignedCaseNumber !== null && (
                                <span
                                  className={`ml-1 text-[10px] font-mono-tabular ${
                                    selected ? 'text-blue-100' : 'text-zinc-400'
                                  }`}
                                >
                                  #{unit.assignedCaseNumber}
                                </span>
                              )}
                            </td>
                            <td className="px-1.5 py-1 text-[10px] uppercase whitespace-nowrap">
                              <span
                                className={
                                  selected
                                    ? 'text-blue-100'
                                    : unit.isHeavyUnit
                                    ? 'text-amber-300'
                                    : 'text-zinc-400'
                                }
                              >
                                {unit.vehicleKind}
                              </span>
                            </td>
                            <td className="px-1.5 py-1 text-right text-[10px] whitespace-nowrap">
                              {unit.seatedCount ?? 0}/{unit.seatCapacity ?? 2}
                            </td>
                            <td
                              className={`px-1.5 py-1 text-right text-[10px] whitespace-nowrap ${
                                selected
                                  ? 'text-blue-100'
                                  : unit.morale < 30
                                  ? 'text-red-300'
                                  : unit.morale < 60
                                  ? 'text-amber-300'
                                  : 'text-emerald-300'
                              }`}
                            >
                              {unit.morale}%
                            </td>
                            <td
                              className={`px-1.5 py-1 text-right text-[10px] whitespace-nowrap ${
                                unit.downedOfficers > 0 || unit.immobilized
                                  ? 'text-red-300'
                                  : unit.reversing ||
                                    unit.fleeingOfficers > 0 ||
                                    unit.status === UnitStatus.Retreating ||
                                    unit.status === UnitStatus.DeployingSpikes
                                  ? 'text-amber-300'
                                  : selected
                                  ? 'text-blue-100'
                                  : 'text-zinc-300'
                              }`}
                            >
                              {statusText}
                              {unit.speedKmh > 0 ? ` ${unit.speedKmh}` : ''}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {selectedUnit && (
                  <div className="ui-subpanel p-2 space-y-2 text-xs">
                    <div className="flex items-center justify-between font-mono-tabular text-[11px] text-zinc-300">
                      <span>
                        {selectedUnit.callsign} · {selectedUnit.vehicleKind.toUpperCase()}
                      </span>
                      <span>{selectedUnit.liveryLabel}</span>
                    </div>
                    <div className="border border-zinc-700 bg-zinc-900/70 px-2 py-1 font-mono-tabular text-[10px] space-y-0.5">
                      <div className="flex justify-between text-sky-300">
                        <span>Task: {selectedUnit.activeGoal}</span>
                        <span>
                          {selectedUnit.seatedCount ?? 0}/{selectedUnit.seatCapacity ?? 2} Seated
                        </span>
                      </div>
                      <div className="text-zinc-400 truncate">{selectedUnit.goalReason}</div>
                      <div className="flex justify-between text-zinc-400">
                        <span>
                          {selectedUnit.assignedCaseNumber !== null
                            ? `Case #${selectedUnit.assignedCaseNumber} (${selectedUnit.assignedRole ?? 'assigned'})`
                            : 'Unassigned'}
                        </span>
                        <span>
                          Stage: {selectedUnit.lightbarStage.toUpperCase()} · {selectedUnit.lightbarId}
                        </span>
                      </div>
                      {selectedUnit.mounted && !selectedUnit.hasDriver && (
                        <div className="text-amber-300 font-semibold">
                          NO DRIVER SEATED — driving &amp; siren locked
                        </div>
                      )}
                    </div>

                    {selectedUnit.seats.length > 0 && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] text-zinc-400 uppercase tracking-wider font-mono-tabular">
                          <span>Seat Map</span>
                          <span>
                            {selectedUnit.prisonerCount > 0
                              ? `${selectedUnit.prisonerCount} Prisoner`
                              : selectedUnit.hasDriver
                              ? 'Driver Ready'
                              : 'No Driver'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1 font-mono-tabular text-[10px]">
                          {selectedUnit.seats.map((seat) => {
                            const roleShort = seat.canDrive
                              ? `S${seat.slotIndex + 1} DRV`
                              : seat.allowPrisoner && !seat.allowOfficer
                              ? `S${seat.slotIndex + 1} PRIS`
                              : `S${seat.slotIndex + 1} ${seat.role.slice(0, 4).toUpperCase()}`;
                            const occText =
                              seat.occupiedByKind === 'officer'
                                ? 'OFFICER'
                                : seat.occupiedByKind === 'prisoner'
                                ? 'PRISONER'
                                : 'EMPTY';
                            return (
                              <div
                                key={seat.slotIndex}
                                className={`flex items-center justify-between border px-1.5 py-1 rounded-none ${
                                  seat.occupiedByKind === 'prisoner'
                                    ? 'border-amber-400/80 bg-amber-900/40 text-amber-100'
                                    : seat.occupiedByKind === 'officer'
                                    ? 'border-sky-400/70 bg-sky-900/35 text-sky-100'
                                    : 'border-zinc-700 bg-zinc-900/60 text-zinc-400'
                                }`}
                              >
                                <span className="font-semibold">{roleShort}</span>
                                <span>{occText}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="space-y-1 border border-zinc-700 bg-zinc-900/60 p-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono-tabular">
                        <span className="text-zinc-300 uppercase tracking-wider">
                          Emergency Lighting
                        </span>
                        <button
                          type="button"
                          onClick={() => onResetUnitLightbarAuto(selectedUnit.id)}
                          className="border border-zinc-600 bg-zinc-800 px-1.5 py-0.5 text-[9px] text-zinc-200 hover:bg-zinc-700 cursor-pointer rounded-none"
                          title="Return lightbar stage to automatic AI state control"
                        >
                          AUTO
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-1 font-mono-tabular text-[10px]">
                        {(
                          [
                            { stage: 'off', label: 'OFF' },
                            { stage: 'cruise', label: 'CRUISE' },
                            { stage: 'rear_amber', label: 'AMBER' },
                            { stage: 'code2', label: 'CODE 2' },
                            { stage: 'code3', label: 'CODE 3' },
                            { stage: 'scene_flood', label: 'FLOOD' },
                          ] as Array<{ stage: LightbarStage; label: string }>
                        ).map((item) => {
                          const active = selectedUnit.lightbarStage === item.stage;
                          const disabled =
                            item.stage !== 'off' && !selectedUnit.canOperateLights;
                          return (
                            <button
                              key={item.stage}
                              type="button"
                              disabled={disabled}
                              onClick={() =>
                                onSetUnitLightbarStage(selectedUnit.id, item.stage)
                              }
                              title={
                                disabled
                                  ? 'Requires officer seated in front lighting control seat'
                                  : `Set lightbar stage to ${item.label}`
                              }
                              className={`border py-1 font-semibold rounded-none ${
                                disabled
                                  ? 'border-zinc-700 bg-zinc-800/60 text-zinc-600 cursor-not-allowed'
                                  : active
                                  ? 'border-sky-400 bg-sky-600 text-white cursor-pointer'
                                  : 'border-zinc-600 bg-zinc-800 text-zinc-200 hover:bg-zinc-700 cursor-pointer'
                              }`}
                            >
                              {item.label}
                            </button>
                          );
                        })}
                      </div>
                      <div className="grid grid-cols-3 gap-1 font-mono-tabular text-[10px]">
                        <button
                          type="button"
                          disabled={!selectedUnit.takedownsOn && !selectedUnit.canOperateLights}
                          onClick={() => onToggleUnitTakedowns(selectedUnit.id)}
                          className={`border py-1 font-medium rounded-none ${
                            !selectedUnit.takedownsOn && !selectedUnit.canOperateLights
                              ? 'border-zinc-700 bg-zinc-800/60 text-zinc-600 cursor-not-allowed'
                              : selectedUnit.takedownsOn
                              ? 'border-zinc-200 bg-zinc-100 text-zinc-900 cursor-pointer'
                              : 'border-zinc-600 bg-zinc-800 text-zinc-300 hover:bg-zinc-700 cursor-pointer'
                          }`}
                        >
                          TD {selectedUnit.takedownsOn ? 'ON' : 'OFF'}
                        </button>
                        <button
                          type="button"
                          disabled={!selectedUnit.alleyOn && !selectedUnit.canOperateLights}
                          onClick={() => onToggleUnitAlleyLights(selectedUnit.id)}
                          className={`border py-1 font-medium rounded-none ${
                            !selectedUnit.alleyOn && !selectedUnit.canOperateLights
                              ? 'border-zinc-700 bg-zinc-800/60 text-zinc-600 cursor-not-allowed'
                              : selectedUnit.alleyOn
                              ? 'border-zinc-200 bg-zinc-100 text-zinc-900 cursor-pointer'
                              : 'border-zinc-600 bg-zinc-800 text-zinc-300 hover:bg-zinc-700 cursor-pointer'
                          }`}
                        >
                          ALLEY {selectedUnit.alleyOn ? 'ON' : 'OFF'}
                        </button>
                        <button
                          type="button"
                          disabled={!selectedUnit.advisorOn && !selectedUnit.canOperateLights}
                          onClick={() => onToggleUnitTrafficAdvisor(selectedUnit.id)}
                          className={`border py-1 font-medium rounded-none ${
                            !selectedUnit.advisorOn && !selectedUnit.canOperateLights
                              ? 'border-zinc-700 bg-zinc-800/60 text-zinc-600 cursor-not-allowed'
                              : selectedUnit.advisorOn
                              ? 'border-amber-400 bg-amber-500 text-zinc-950 font-semibold cursor-pointer'
                              : 'border-zinc-600 bg-zinc-800 text-zinc-300 hover:bg-zinc-700 cursor-pointer'
                          }`}
                        >
                          ADV {selectedUnit.advisorOn ? 'ON' : 'OFF'}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={onToggleMount}
                        disabled={!canToggleMount}
                        className={`flex items-center justify-center gap-1 border px-2 py-1 font-medium whitespace-nowrap shrink-0 rounded-none ${
                          canToggleMount
                            ? 'border-zinc-500 bg-zinc-700 text-zinc-100 hover:bg-zinc-600 cursor-pointer'
                            : 'border-zinc-700 bg-zinc-800/70 text-zinc-500 cursor-not-allowed'
                        }`}
                      >
                        <Users className="h-3.5 w-3.5" />
                        {selectedUnit.mounted ? 'Dismount Crew' : 'Mount Crew'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onSetCameraMode(CameraMode.FollowUnit)}
                        className={`flex items-center justify-center gap-1 border px-2 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer rounded-none ${
                          snapshot.cameraMode === CameraMode.FollowUnit
                            ? 'border-blue-400 bg-blue-600 text-white'
                            : 'border-zinc-500 bg-zinc-700 text-zinc-100 hover:bg-zinc-600'
                        }`}
                      >
                        <Camera className="h-3.5 w-3.5" />
                        Follow Unit
                      </button>
                    </div>

                    {snapshot.paintPalette.length > 0 && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-zinc-300">
                          <span>Base Paint</span>
                          <button
                            type="button"
                            onClick={() => {
                              const others = snapshot.paintPalette.filter(
                                (s) => s.hex !== selectedUnit.baseColorHex,
                              );
                              const pick =
                                others[Math.floor(Math.random() * others.length)] ??
                                snapshot.paintPalette[0];
                              if (pick) onSetUnitBaseColor(selectedUnit.id, pick.hex);
                            }}
                            className="flex items-center gap-1 border border-zinc-500 bg-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-600 cursor-pointer rounded-none"
                          >
                            <Shuffle className="h-3 w-3" />
                            Random
                          </button>
                        </div>
                        <div className="grid grid-cols-8 gap-1">
                          {snapshot.paintPalette.map((swatch) => {
                            const active = selectedUnit.baseColorHex === swatch.hex;
                            const cssHex = `#${swatch.hex.toString(16).padStart(6, '0')}`;
                            return (
                              <button
                                key={swatch.id}
                                type="button"
                                onClick={() => onSetUnitBaseColor(selectedUnit.id, swatch.hex)}
                                title={swatch.label}
                                aria-label={`Set ${selectedUnit.callsign} paint to ${swatch.label}`}
                                style={{ backgroundColor: cssHex }}
                                className={`h-5 w-full border cursor-pointer rounded-none ${
                                  active
                                    ? 'border-white ring-1 ring-blue-400'
                                    : 'border-zinc-500 hover:border-zinc-200'
                                }`}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
                <div className="max-h-60 overflow-y-auto border border-zinc-600 bg-zinc-900/75">
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="sticky top-0 z-10 bg-zinc-800 text-[10px] uppercase tracking-wider text-zinc-400 border-b border-zinc-600">
                      <tr>
                        <th className="px-1.5 py-1 font-medium">Officer</th>
                        <th className="px-1.5 py-1 font-medium">Unit</th>
                        <th className="px-1.5 py-1 font-medium text-right">HP / Mor</th>
                        <th className="px-1.5 py-1 font-medium text-right">State</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800 font-mono-tabular">
                      {snapshot.officers.map((off) => {
                        const selected = off.id === snapshot.selectedOfficerId;
                        const stateLabel =
                          off.hp <= 0
                            ? 'KIA'
                            : off.incapacitated
                            ? 'Down'
                            : off.cowardiceState === 'fleeing'
                            ? 'Panicking'
                            : off.cowardiceState === 'suppressed'
                            ? 'Pinned'
                            : off.locationState === 'in_precinct'
                            ? 'Precinct'
                            : off.boardingState === 'seated'
                            ? 'In Car'
                            : off.boardingState === 'entering'
                            ? 'Boarding'
                            : 'On Foot';

                        return (
                          <tr
                            key={off.id}
                            onClick={() => onSelectOfficer?.(off.id)}
                            className={`cursor-pointer transition-colors ${
                              selected
                                ? 'bg-blue-600/90 text-white'
                                : off.isHeavy
                                ? 'bg-zinc-800/80 text-amber-100 hover:bg-zinc-700'
                                : 'bg-zinc-900/50 text-zinc-100 hover:bg-zinc-700/80'
                            }`}
                          >
                            <td className="px-1.5 py-1 font-sans font-medium whitespace-nowrap">
                              {off.label}
                            </td>
                            <td className="px-1.5 py-1 text-[10px] whitespace-nowrap">
                              <span
                                className={
                                  selected
                                    ? 'text-blue-100'
                                    : off.unitCallsign
                                    ? 'text-zinc-300'
                                    : 'text-sky-300'
                                }
                              >
                                {off.unitCallsign ?? 'Solo'}
                              </span>
                            </td>
                            <td className="px-1.5 py-1 text-right text-[10px] whitespace-nowrap">
                              <span>{off.hp}</span>
                              <span className={selected ? 'text-blue-100' : 'text-zinc-500'}>
                                {' '}
                                /{' '}
                              </span>
                              <span
                                className={
                                  selected
                                    ? 'text-blue-100'
                                    : off.morale < 30
                                    ? 'text-red-300'
                                    : off.morale < 60
                                    ? 'text-amber-300'
                                    : 'text-emerald-300'
                                }
                              >
                                {off.morale}%
                              </span>
                            </td>
                            <td
                              className={`px-1.5 py-1 text-right text-[10px] whitespace-nowrap ${
                                off.hp <= 0 || off.incapacitated
                                  ? 'text-red-300'
                                  : off.cowardiceState === 'fleeing' ||
                                    off.cowardiceState === 'suppressed'
                                  ? 'text-amber-300'
                                  : selected
                                  ? 'text-blue-100'
                                  : 'text-zinc-300'
                              }`}
                            >
                              {stateLabel}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {selectedOfficer && (
                  <div className="ui-subpanel p-2 space-y-2 text-xs">
                    <div className="flex items-center justify-between font-mono-tabular text-[11px] text-zinc-200">
                      <span>{selectedOfficer.label}</span>
                      <span className="uppercase text-zinc-400">
                        {selectedOfficer.weaponKind} ·{' '}
                        {selectedOfficer.unitCallsign ?? 'Standalone'}
                      </span>
                    </div>
                    <div className="border border-zinc-700 bg-zinc-900/70 px-2 py-1 font-mono-tabular text-[10px] space-y-0.5">
                      <div className="flex justify-between text-sky-300">
                        <span>Goal: {selectedOfficer.activeGoal}</span>
                        <span>
                          Morale {selectedOfficer.morale}% ({selectedOfficer.cowardiceState})
                        </span>
                      </div>
                      <div className="flex justify-between text-zinc-400">
                        <span>
                          HP {selectedOfficer.hp}/{selectedOfficer.maxHp}
                        </span>
                        <span>
                          Seat: {selectedOfficer.boardingState} ({selectedOfficer.locationState})
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectOfficer?.(selectedOfficer.id);
                          onSetCameraMode(CameraMode.FollowUnit);
                        }}
                        className={`flex items-center justify-center gap-1 border px-2 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer rounded-none ${
                          snapshot.cameraMode === CameraMode.FollowUnit &&
                          snapshot.selectedOfficerId === selectedOfficer.id
                            ? 'border-blue-400 bg-blue-600 text-white'
                            : 'border-zinc-500 bg-zinc-700 text-zinc-100 hover:bg-zinc-600'
                        }`}
                      >
                        <Camera className="h-3.5 w-3.5" />
                        Follow Cop
                      </button>

                      <button
                        type="button"
                        disabled={!selectedOfficer.unitId}
                        onClick={() => {
                          if (selectedOfficer.unitId) {
                            onSelectUnit(selectedOfficer.unitId);
                            setRosterTab('units');
                          }
                        }}
                        className={`flex items-center justify-center gap-1 border px-2 py-1 font-medium whitespace-nowrap shrink-0 rounded-none ${
                          selectedOfficer.unitId
                            ? 'border-zinc-500 bg-zinc-700 text-zinc-100 hover:bg-zinc-600 cursor-pointer'
                            : 'border-zinc-700 bg-zinc-800/70 text-zinc-500 cursor-not-allowed'
                        }`}
                      >
                        <Car className="h-3.5 w-3.5" />
                        {selectedOfficer.unitCallsign ?? 'No Cruiser'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );

      case 'dispatch':
        return (
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2.5">
                <div className="space-y-2 text-xs">
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={onTriggerCrime}
                      className="flex items-center justify-center gap-1 border border-red-400/70 bg-red-600/90 px-2 py-1.5 font-semibold text-white hover:bg-red-500 cursor-pointer whitespace-nowrap shrink-0 rounded-none"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                      Foot Crime
                    </button>
                    <button
                      type="button"
                      onClick={onTriggerPursuit}
                      className="flex items-center justify-center gap-1 border border-orange-400/70 bg-orange-600/90 px-2 py-1.5 font-semibold text-white hover:bg-orange-500 cursor-pointer whitespace-nowrap shrink-0 rounded-none"
                    >
                      <Car className="h-3.5 w-3.5" />
                      Pursuit
                    </button>
                    <button
                      type="button"
                      disabled={!canRequestBackup}
                      onClick={() => onRequestBackup()}
                      className={`flex items-center justify-center gap-1 border px-2 py-1.5 font-medium whitespace-nowrap shrink-0 rounded-none ${
                        canRequestBackup
                          ? 'border-blue-400/70 bg-blue-600/40 text-blue-100 hover:bg-blue-600/60 cursor-pointer'
                          : 'border-zinc-700 bg-zinc-800/70 text-zinc-500 cursor-not-allowed'
                      }`}
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Call Backup
                    </button>
                    <button
                      type="button"
                      disabled={!canDeployNailMat}
                      onClick={onDeployNailMat}
                      className={`flex items-center justify-center gap-1 border px-2 py-1.5 font-medium whitespace-nowrap shrink-0 rounded-none ${
                        canDeployNailMat
                          ? 'border-amber-400/70 bg-amber-600/35 text-amber-100 hover:bg-amber-600/50 cursor-pointer'
                          : 'border-zinc-700 bg-zinc-800/70 text-zinc-500 cursor-not-allowed'
                      }`}
                    >
                      <TriangleAlert className="h-3.5 w-3.5" />
                      Nail Mat
                    </button>
                  </div>

                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-zinc-300">
                      <span>Active Cases</span>
                      <span className="font-mono-tabular text-zinc-400">
                        {snapshot.activeCrimes.length}
                      </span>
                    </div>
                    {snapshot.activeCrimes.length === 0 ? (
                      <div className="text-[11px] text-zinc-400">
                        No active incidents. Dispatch standby patrol or trigger a call.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {snapshot.activeCrimes.map((crime) => {
                          const urgColor =
                            crime.urgencyLevel === 'critical'
                              ? 'bg-red-500'
                              : crime.urgencyLevel === 'high'
                              ? 'bg-orange-500'
                              : crime.urgencyLevel === 'medium'
                              ? 'bg-amber-400'
                              : 'bg-sky-400';
                          const urgBadge =
                            crime.urgencyLevel === 'critical'
                              ? 'border-red-400/80 bg-red-600/80 text-white'
                              : crime.urgencyLevel === 'high'
                              ? 'border-orange-400/80 bg-orange-600/70 text-white'
                              : crime.urgencyLevel === 'medium'
                              ? 'border-amber-400/70 bg-amber-600/40 text-amber-100'
                              : 'border-zinc-500 bg-zinc-700 text-zinc-200';
                          const caseCanBackup = hasStandbyUnit && crime.suspectAlive;

                          return (
                            <div
                              key={crime.id}
                              className="border border-zinc-600 bg-zinc-800/75 p-1.5 space-y-1 rounded-none"
                            >
                              <div className="flex items-center justify-between gap-1 text-[11px]">
                                <span className="font-medium text-zinc-100 truncate">
                                  <span className="font-mono-tabular text-zinc-300">
                                    #{crime.caseNumber}
                                  </span>{' '}
                                  {crime.type}
                                </span>
                                <span
                                  className={`shrink-0 border px-1 text-[10px] font-mono-tabular font-semibold uppercase ${urgBadge}`}
                                >
                                  {crime.urgencyLevel} {crime.urgency}
                                </span>
                              </div>

                              <div className="h-1 w-full bg-zinc-700">
                                <div
                                  className={`h-full ${urgColor}`}
                                  style={{ width: `${crime.urgency}%` }}
                                />
                              </div>

                              <div className="flex items-center justify-between gap-1 text-[10px] font-mono-tabular text-zinc-300">
                                <span className="truncate">
                                  <span className="text-amber-300">
                                    {'★'.repeat(Math.max(1, Math.min(5, crime.wantedLevel)))}
                                    {'☆'.repeat(Math.max(0, 5 - crime.wantedLevel))}
                                  </span>{' '}
                                  · {crime.wantedReason}
                                </span>
                                <span className="shrink-0 uppercase text-zinc-200 border border-zinc-600 bg-zinc-900 px-1">
                                  {crime.suspectArsenal}
                                </span>
                              </div>

                              <div className="flex items-center justify-between gap-1 text-[10px] font-mono-tabular text-zinc-300">
                                <span>
                                  {crime.district} ·{' '}
                                  <span
                                    className={
                                      crime.sightStatus === 'visual'
                                        ? 'text-emerald-300'
                                        : crime.showQuestionMark
                                        ? 'text-red-300 font-semibold'
                                        : 'text-amber-300'
                                    }
                                  >
                                    {crime.sightStatus === 'visual'
                                      ? 'VISUAL'
                                      : crime.showQuestionMark
                                      ? '? LOST SIGHT'
                                      : 'PREDICTED'}
                                  </span>
                                </span>
                                <span>
                                  {crime.custodyState !== 'free'
                                    ? crime.custodyState.replace('_', ' ').toUpperCase()
                                    : !crime.suspectAlive
                                    ? 'Neutralized'
                                    : crime.inVehiclePursuit
                                    ? `Veh ${crime.vehicleHp}%`
                                    : `HP ${crime.suspectHp}%`}
                                </span>
                              </div>

                              <div className="flex items-center justify-between gap-1 pt-0.5">
                                <div className="flex flex-wrap gap-1">
                                  {crime.assignedUnits.length > 0 ? (
                                    crime.assignedUnits.map((u) => (
                                      <button
                                        key={u.unitId}
                                        type="button"
                                        onClick={() => onSelectUnit(u.unitId)}
                                        className={`border px-1 py-0 text-[10px] font-mono-tabular cursor-pointer rounded-none ${
                                          u.unitId === snapshot.selectedUnitId
                                            ? 'border-blue-400 bg-blue-600 text-white'
                                            : 'border-zinc-500 bg-zinc-700 text-zinc-200 hover:bg-zinc-600'
                                        }`}
                                        title={`${u.callsign} (${u.role})`}
                                      >
                                        {u.callsign}
                                        {u.reversing ? ' REV' : ''}
                                      </button>
                                    ))
                                  ) : (
                                    <span className="text-[10px] text-amber-300">
                                      Awaiting unit
                                    </span>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  disabled={!caseCanBackup}
                                  onClick={() => onRequestBackup(crime.id)}
                                  className={`shrink-0 border px-1.5 py-0 text-[10px] font-medium rounded-none ${
                                    caseCanBackup
                                      ? 'border-blue-400/70 bg-blue-600/35 text-blue-100 hover:bg-blue-600/60 cursor-pointer'
                                      : 'border-zinc-700 bg-zinc-800 text-zinc-500 cursor-not-allowed'
                                  }`}
                                >
                                  +Backup
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-300">Driving Profile</div>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { mode: DrivingMode.Standard, label: 'Standard' },
                        { mode: DrivingMode.Aggressive, label: 'Aggressive' },
                      ].map((item) => (
                        <button
                          key={item.mode}
                          type="button"
                          onClick={() => onSetDrivingMode(item.mode)}
                          className={`border py-1 font-medium cursor-pointer rounded-none ${
                            snapshot.drivingMode === item.mode
                              ? item.mode === DrivingMode.Aggressive
                                ? 'border-amber-400 bg-amber-600 text-white'
                                : 'border-zinc-300 bg-zinc-200 text-zinc-900'
                              : 'border-zinc-600 bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-300">Backup Escalation</div>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { mode: BackupMode.Minimal, label: 'Solo' },
                        { mode: BackupMode.Standard, label: 'Standard' },
                        { mode: BackupMode.Perimeter, label: 'Perimeter' },
                        { mode: BackupMode.FullScale, label: 'Code 99' },
                      ].map((item) => (
                        <button
                          key={item.mode}
                          type="button"
                          onClick={() => onSetBackupMode(item.mode)}
                          className={`border py-1 font-medium cursor-pointer rounded-none ${
                            snapshot.backupMode === item.mode
                              ? item.mode === BackupMode.FullScale
                                ? 'border-red-400 bg-red-600 text-white'
                                : item.mode === BackupMode.Perimeter
                                ? 'border-blue-400 bg-blue-600 text-white'
                                : 'border-zinc-300 bg-zinc-200 text-zinc-900'
                              : 'border-zinc-600 bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ui-subpanel p-2 space-y-2">
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-zinc-300">Auto-Crime Rate</span>
                        <span className="font-mono-tabular text-zinc-100">
                          {Math.round(snapshot.crimeProbability * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round(snapshot.crimeProbability * 100)}
                        onChange={(e) => onSetCrimeProbability(Number(e.target.value) / 100)}
                        className="sharp-slider w-full"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-zinc-300">Officer Cowardice</span>
                        <span className="font-mono-tabular text-zinc-100">
                          {Math.round(snapshot.cowardiceLevel * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round(snapshot.cowardiceLevel * 100)}
                        onChange={(e) => onSetCowardiceLevel(Number(e.target.value) / 100)}
                        className="sharp-slider w-full"
                      />
                    </label>
                  </div>
                </div>
          </div>
        );

      case 'world':
        return (
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2.5">
                <div className="space-y-2 text-xs">
                  {/* Live Map Switcher */}
                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-zinc-300">
                      <span className="flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-sky-400" />
                        Active City Map ({snapshot.availableMaps.length})
                      </span>
                      <span className="font-mono-tabular text-[10px] text-sky-300">
                        {snapshot.activeMapId}
                      </span>
                    </div>
                    <div className="space-y-1">
                      {snapshot.availableMaps.map((m) => {
                        const active = m.id === snapshot.activeMapId;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => onSwitchMap(m.id)}
                            className={`w-full text-left border px-2 py-1.5 cursor-pointer rounded-none ${
                              active
                                ? 'border-sky-400 bg-sky-600/80 text-white'
                                : 'border-zinc-600 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                            }`}
                          >
                            <div className="flex items-center justify-between font-medium">
                              <span>{m.name}</span>
                              <span className="font-mono-tabular text-[10px] opacity-80">
                                {m.id}
                              </span>
                            </div>
                            {m.description && (
                              <div className="text-[10px] opacity-80 truncate">
                                {m.description}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Data-Driven Lightbars from Pack V3 */}
                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-zinc-300">
                      <span className="flex items-center gap-1">
                        <Siren className="h-3.5 w-3.5 text-rose-400" />
                        Pack Lightbar Hardware
                      </span>
                      <span className="font-mono-tabular text-[10px] text-zinc-400">
                        {snapshot.availableLightbars.length} presets
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {snapshot.availableLightbars.map((lb) => (
                        <button
                          key={lb.id}
                          type="button"
                          onClick={() => onSetLightbarById(lb.id)}
                          className={`border px-1.5 py-1 text-[10px] font-medium truncate cursor-pointer rounded-none ${
                            snapshot.activeLightbarId === lb.id
                              ? 'border-zinc-200 bg-zinc-200 text-zinc-900 font-semibold'
                              : 'border-zinc-600 bg-zinc-700 text-zinc-200 hover:bg-zinc-600'
                          }`}
                          title={lb.name}
                        >
                          {lb.name}
                        </button>
                      ))}
                    </div>
                    <div className="border-t border-zinc-700 pt-1.5 space-y-1">
                      <div className="flex items-center justify-between text-[10px] font-mono-tabular text-zinc-300">
                        <span>Fleet Lighting Stage</span>
                        <span className="text-sky-300 uppercase">
                          {snapshot.fleetLightbarStage ?? 'AUTO'}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1 font-mono-tabular text-[10px]">
                        <button
                          type="button"
                          onClick={() => onSetFleetLightbarStage(null)}
                          className={`border py-1 font-medium cursor-pointer rounded-none ${
                            !snapshot.fleetLightbarStage
                              ? 'border-sky-400 bg-sky-600 text-white'
                              : 'border-zinc-600 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                          }`}
                        >
                          AUTO
                        </button>
                        {(
                          [
                            { stage: 'off', label: 'OFF' },
                            { stage: 'cruise', label: 'CRUISE' },
                            { stage: 'rear_amber', label: 'AMBER' },
                            { stage: 'code2', label: 'CODE 2' },
                            { stage: 'code3', label: 'CODE 3' },
                            { stage: 'scene_flood', label: 'FLOOD' },
                          ] as Array<{ stage: LightbarStage; label: string }>
                        ).map((item) => (
                          <button
                            key={item.stage}
                            type="button"
                            onClick={() => onSetFleetLightbarStage(item.stage)}
                            className={`border py-1 font-medium cursor-pointer rounded-none ${
                              snapshot.fleetLightbarStage === item.stage
                                ? 'border-sky-400 bg-sky-600 text-white'
                                : 'border-zinc-600 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-300">Siren Tone</div>
                    <div className="grid grid-cols-3 gap-1">
                      {[
                        { pattern: SirenPattern.AutoCycle, label: 'Auto' },
                        { pattern: SirenPattern.Wail, label: 'Wail' },
                        { pattern: SirenPattern.Yelp, label: 'Yelp' },
                        { pattern: SirenPattern.Phaser, label: 'Phaser' },
                        { pattern: SirenPattern.HiLo, label: 'Hi-Lo' },
                      ].map((item) => (
                        <button
                          key={item.pattern}
                          type="button"
                          onClick={() => onSetSirenPattern(item.pattern)}
                          className={`border py-1 font-medium cursor-pointer rounded-none ${
                            snapshot.sirenPattern === item.pattern
                              ? 'border-zinc-300 bg-zinc-200 text-zinc-900'
                              : 'border-zinc-600 bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="flex items-center gap-1 text-[11px] font-medium text-zinc-300">
                      <CloudRain className="h-3.5 w-3.5" />
                      Weather
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { weather: WeatherCondition.Clear, label: 'Clear' },
                        { weather: WeatherCondition.Overcast, label: 'Overcast' },
                        { weather: WeatherCondition.Rain, label: 'Rain' },
                        { weather: WeatherCondition.HeavyFog, label: 'Heavy Fog' },
                      ].map((item) => (
                        <button
                          key={item.weather}
                          type="button"
                          onClick={() => onSetWeather(item.weather)}
                          className={`border py-1 font-medium cursor-pointer rounded-none ${
                            snapshot.weather === item.weather
                              ? 'border-sky-400 bg-sky-600 text-white'
                              : 'border-zinc-600 bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ui-subpanel p-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-zinc-300">
                      <span className="flex items-center gap-1">
                        <Camera className="h-3.5 w-3.5" />
                        Camera Mode
                      </span>
                      <button
                        type="button"
                        onClick={onResetCamera}
                        className="flex items-center gap-1 border border-zinc-500 bg-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-zinc-600 cursor-pointer rounded-none"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset (0)
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { mode: CameraMode.Overview, label: 'Tactical (1)' },
                        { mode: CameraMode.FreeFly, label: 'Free Fly (2)' },
                        { mode: CameraMode.FollowUnit, label: 'Follow (3)' },
                        { mode: CameraMode.RearLightbar, label: 'Lightbar (4)' },
                      ].map((item) => (
                        <button
                          key={item.mode}
                          type="button"
                          onClick={() => onSetCameraMode(item.mode)}
                          className={`border py-1 font-medium cursor-pointer rounded-none ${
                            snapshot.cameraMode === item.mode
                              ? 'border-blue-400 bg-blue-600 text-white'
                              : 'border-zinc-600 bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
          </div>
        );

      case 'settings':
        return (
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2.5">
                <div className="space-y-2 text-xs">
                  <div className="grid grid-cols-5 gap-0.5 border border-zinc-600 bg-zinc-900/60 p-0.5">
                    {(
                      [
                        { id: 'sim', label: 'Sim' },
                        { id: 'audio', label: 'Audio' },
                        { id: 'graphics', label: 'Physics' },
                        { id: 'keybinds', label: 'Keys' },
                        { id: 'hud', label: 'HUD' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSettingsTab(t.id)}
                        className={`py-1 text-[10px] font-medium whitespace-nowrap cursor-pointer rounded-none ${
                          settingsTab === t.id
                            ? 'bg-zinc-200 text-zinc-900 font-semibold'
                            : 'text-zinc-300 hover:bg-zinc-700/70'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {settingsTab === 'sim' && (
                    <div className="ui-subpanel p-2 space-y-2">
                      <button
                        type="button"
                        onClick={onToggleSimSpeed}
                        className="w-full flex items-center justify-center gap-1 border border-zinc-500 bg-zinc-700 py-1.5 font-mono-tabular font-medium text-zinc-100 hover:bg-zinc-600 cursor-pointer rounded-none"
                      >
                        <Gauge className="h-3.5 w-3.5" />
                        Simulation Speed: {snapshot.simSpeed}x
                      </button>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-300">Auto-Crime Rate</span>
                          <span className="font-mono-tabular text-zinc-100">
                            {Math.round(snapshot.crimeProbability * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round(snapshot.crimeProbability * 100)}
                          onChange={(e) => onSetCrimeProbability(Number(e.target.value) / 100)}
                          className="sharp-slider w-full"
                        />
                      </label>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-300">Officer Cowardice</span>
                          <span className="font-mono-tabular text-zinc-100">
                            {Math.round(snapshot.cowardiceLevel * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round(snapshot.cowardiceLevel * 100)}
                          onChange={(e) => onSetCowardiceLevel(Number(e.target.value) / 100)}
                          className="sharp-slider w-full"
                        />
                      </label>
                    </div>
                  )}

                  {settingsTab === 'audio' && (
                    <div className="ui-subpanel p-2 space-y-2">
                      <button
                        type="button"
                        onClick={onToggleAudio}
                        className={`w-full flex items-center justify-center gap-1 border py-1.5 font-medium cursor-pointer rounded-none ${
                          snapshot.audioEnabled
                            ? 'border-amber-400/70 bg-amber-600/30 text-amber-200 hover:bg-amber-600/45'
                            : 'border-zinc-600 bg-zinc-700 text-zinc-300 hover:bg-zinc-600'
                        }`}
                      >
                        {snapshot.audioEnabled ? (
                          <Volume2 className="h-3.5 w-3.5" />
                        ) : (
                          <VolumeX className="h-3.5 w-3.5" />
                        )}
                        {snapshot.audioEnabled ? 'Audio Enabled' : 'Audio Muted'}
                      </button>

                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-300">Master Volume</span>
                          <span className="font-mono-tabular text-zinc-100">
                            {Math.round(snapshot.audioVolume * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round(snapshot.audioVolume * 100)}
                          onChange={(e) => onSetAudioVolume(Number(e.target.value) / 100)}
                          className="sharp-slider w-full"
                        />
                      </label>
                    </div>
                  )}

                  {settingsTab === 'graphics' && (
                    <div className="ui-subpanel p-2 space-y-2">
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-300">Crash Intensity</span>
                          <span className="font-mono-tabular text-zinc-100">
                            {Math.round(snapshot.crashIntensity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={50}
                          max={150}
                          step={10}
                          value={Math.round(snapshot.crashIntensity * 100)}
                          onChange={(e) => onSetCrashIntensity(Number(e.target.value) / 100)}
                          className="sharp-slider w-full"
                        />
                      </label>

                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-300">Max Active Physics Parts</span>
                          <span className="font-mono-tabular text-zinc-100">
                            {snapshot.maxPhysicsParts} parts
                          </span>
                        </div>
                        <input
                          type="range"
                          min={8}
                          max={250}
                          step={4}
                          value={snapshot.maxPhysicsParts}
                          onChange={(e) => onSetMaxPhysicsParts(Number(e.target.value))}
                          className="sharp-slider w-full"
                        />
                      </label>

                      <label className="flex items-center justify-between text-[11px] text-zinc-300 cursor-pointer">
                        <span>Debris Road Hitboxes</span>
                        <input
                          type="checkbox"
                          checked={snapshot.debrisObstacles}
                          onChange={(e) => onSetDebrisObstacles(e.target.checked)}
                        />
                      </label>

                      <div className="border-t border-zinc-700 pt-2">
                        <label
                          className="flex items-start justify-between gap-2 text-[10px] text-zinc-500 opacity-70 cursor-not-allowed"
                          title="Pre-launch setting — return to Main Menu to change"
                        >
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1 font-medium text-zinc-400">
                              <FlaskConical className="h-3 w-3" />
                              Experimental Meshes, UVs &amp; Hinges
                            </div>
                            <div>
                              {snapshot.experimentalComplexMeshes ? 'Enabled' : 'Disabled'} ·
                              Pre-launch setting (return to Main Menu to change)
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            disabled
                            checked={snapshot.experimentalComplexMeshes}
                            className="mt-0.5 cursor-not-allowed"
                          />
                        </label>
                      </div>
                    </div>
                  )}

                  {settingsTab === 'keybinds' && (
                    <div className="ui-subpanel p-2 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1 text-[11px] font-medium text-zinc-200">
                          <Keyboard className="h-3.5 w-3.5 text-sky-400" />
                          Keybindings
                        </span>
                        <button
                          type="button"
                          onClick={() => keybindStore.resetAllToDefaults()}
                          className="border border-zinc-500 bg-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-100 hover:bg-zinc-600 cursor-pointer rounded-none"
                        >
                          Reset All
                        </button>
                      </div>
                      <div className="max-h-64 overflow-y-auto space-y-1 pr-0.5">
                        {KEYBIND_ACTIONS.map((action) => {
                          const isCapturing = capturingKeyFor === action.id;
                          return (
                            <div
                              key={action.id}
                              className="flex items-center justify-between gap-1 border border-zinc-700 bg-zinc-900 px-1.5 py-1 text-[10px]"
                            >
                              <span className="text-zinc-200 truncate">{action.label}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setCapturingKeyFor(isCapturing ? null : action.id)
                                }
                                className={`border px-1.5 py-0.5 font-mono-tabular shrink-0 cursor-pointer rounded-none ${
                                  isCapturing
                                    ? 'border-amber-400 bg-amber-600 text-white'
                                    : 'border-zinc-600 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                                }`}
                              >
                                {isCapturing
                                  ? 'Press Key...'
                                  : formatKeyCode(keybinds[action.id])}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {settingsTab === 'hud' && (
                    <div className="ui-subpanel p-2 space-y-2">
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          onClick={() => hudLayoutStore.setEditMode(!hud.editMode)}
                          className={`flex items-center justify-center gap-1 border py-1.5 text-[11px] font-medium cursor-pointer rounded-none ${
                            hud.editMode
                              ? 'border-sky-400 bg-sky-600 text-white'
                              : 'border-zinc-500 bg-zinc-700 text-zinc-100 hover:bg-zinc-600'
                          }`}
                        >
                          <LayoutGrid className="h-3.5 w-3.5" />
                          {hud.editMode ? 'Lock HUD' : 'Move/Resize HUD'}
                        </button>
                        <button
                          type="button"
                          onClick={() => hudLayoutStore.reset()}
                          className="flex items-center justify-center gap-1 border border-zinc-500 bg-zinc-700 py-1.5 text-[11px] font-medium text-zinc-100 hover:bg-zinc-600 cursor-pointer rounded-none"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Reset Layout
                        </button>
                      </div>

                      <div className="space-y-1">
                        {(
                          [
                            { id: 'topBar', label: 'Top Status Bar' },
                            { id: 'minimap', label: 'Tactical Radar Minimap' },
                            { id: 'cameraBar', label: 'Camera & Quick Bar' },
                          ] as Array<{ id: HudWidgetId; label: string }>
                        ).map((w) => (
                          <label
                            key={w.id}
                            className="flex items-center justify-between border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 cursor-pointer"
                          >
                            <span className="flex items-center gap-1">
                              <Eye className="h-3 w-3 text-zinc-400" />
                              {w.label}
                            </span>
                            <input
                              type="checkbox"
                              checked={hud.widgets[w.id].visible}
                              onChange={(e) =>
                                hudLayoutStore.updateWidget(w.id, {
                                  visible: e.target.checked,
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>

                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-300">HUD Opacity</span>
                          <span className="font-mono-tabular text-zinc-100">
                            {Math.round(hud.hudOpacity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={45}
                          max={100}
                          step={5}
                          value={Math.round(hud.hudOpacity * 100)}
                          onChange={(e) =>
                            hudLayoutStore.setHudOpacity(Number(e.target.value) / 100)
                          }
                          className="sharp-slider w-full"
                        />
                      </label>
                    </div>
                  )}
                </div>
          </div>
        );

      case 'assets':
        return (
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2.5">
                <AssetManagerPane
                  snapshot={snapshot}
                  loadedAssets={loadedAssets}
                  busy={assetBusy}
                  onLoadZipPack={onLoadZipPack}
                  onExportZipPack={onExportZipPack}
                  onExportSmpkPack={onExportSmpkPack}
                  onReloadDefaultPack={onReloadDefaultPack}
                  onOpenErrorDialog={onOpenErrorDialog}
                />
          </div>
        );

      case 'devtools':
        return (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-2">
                <DevToolsPane
                  {...devTools}
                  onExportZipPack={onExportZipPack}
                  onExportSmpkPack={onExportSmpkPack}
                  onOpenValidator={onOpenValidator}
                  onApplyLightbarToFleet={onSetLightbarById}
                />
          </div>
        );
    }
  };

  return (
    <>
      <HudEditableFrame
        widgetId="sidebarDock"
        label="Sidebar Dock"
        allowWidthResize={false}
        allowHeightResize={false}
        zIndex={20}
      >
        <nav
          aria-label="Simulation control panes"
          className="pointer-events-auto ui-panel flex flex-col divide-y divide-zinc-600 shadow-lg shrink-0"
        >
          {(Object.keys(PANE_META) as SidebarPaneId[]).map((id) => {
            const isOpen = openPanes.includes(id);
            const isCollapsed = Boolean(isOpen && minimizedPanes[id]);
            const badge = id === 'assets' && snapshot.assetIssues.length > 0;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onTogglePane(id)}
                title={
                  isCollapsed
                    ? `${PANE_META[id].title} (Collapsed — click to restore)`
                    : isOpen
                    ? `${PANE_META[id].title} (Open — click to close)`
                    : `${PANE_META[id].title} (Click to open dialog)`
                }
                aria-label={PANE_META[id].title}
                aria-expanded={isOpen && !isCollapsed}
                className={`relative flex h-9 w-9 items-center justify-center transition-colors cursor-pointer rounded-none ${
                  isCollapsed
                    ? 'bg-zinc-700 text-sky-300 ring-1 ring-inset ring-sky-400/70 hover:bg-zinc-600'
                    : isOpen
                    ? 'bg-zinc-200 text-zinc-900'
                    : 'bg-zinc-800/90 text-zinc-200 hover:bg-zinc-700 hover:text-white'
                }`}
              >
                {PANE_META[id].icon}
                {badge && (
                  <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 bg-amber-400" />
                )}
                {id === 'devtools' && devDirty && (
                  <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 bg-sky-400" />
                )}
                {isCollapsed && (
                  <span className="absolute left-0.5 bottom-0.5 h-1 w-2 bg-sky-400" />
                )}
              </button>
            );
          })}
        </nav>
      </HudEditableFrame>

      {/* Movable, Resizable, Collapsible & Closeable Floating Dialogs */}
      {openPanes.map((paneId, idx) => {
        const meta = PANE_META[paneId];
        const subtitle =
          paneId === 'devtools' && devTools.state
            ? devTools.state.devMode === 'world'
              ? 'World Instance Mode'
              : `Asset Editor · ${devTools.state.assetTab.toUpperCase()}`
            : paneId === 'units'
            ? `${snapshot.units.length} cars · ${snapshot.officers.length} cops`
            : paneId === 'dispatch'
            ? `${snapshot.activeCrimes.length} active`
            : paneId === 'world'
            ? snapshot.mapName
            : undefined;

        return (
          <DraggableResizableWindow
            key={paneId}
            title={meta.title}
            subtitle={subtitle}
            icon={meta.icon}
            defaultPos={meta.defaultPos}
            defaultSize={meta.defaultSize}
            minSize={meta.minSize}
            minimized={Boolean(minimizedPanes[paneId])}
            onToggleMinimize={() => onToggleMinimizePane(paneId)}
            onFocus={() => onFocusPane(paneId)}
            onClose={() => onClosePane(paneId)}
            zIndex={30 + idx}
          >
            {renderPaneBody(paneId)}
          </DraggableResizableWindow>
        );
      })}
    </>
  );
};
