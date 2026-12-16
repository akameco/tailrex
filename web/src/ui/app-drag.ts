import { app } from "../app";
import { dragReport, type Cell, type DragPhase } from "../core/mouse-report";
import { sendMouseReport } from "../terminal-input";

export function sendDrag(phase: DragPhase, cell: Cell) {
  const { view } = app;
  if (!view) return;
  const report = dragReport(view.modes(), phase, cell);
  if (report) sendMouseReport(report);
}
