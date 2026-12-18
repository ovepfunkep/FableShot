"use strict";

const $ = (id) => document.getElementById(id);
const original = $("original");
const rectified = $("rectified");
const state = {
  result: null, photo: null, rectPhoto: null, rows: [], marker: [], mode: null, drag: null, busy: false,
  roiDraft: [], selected: null, zoom: false, source: null, scanId: null,
  view: "review", truthFrame: null, truthDrafts: new Map(), truthPredictions: new Map(),
  truthGesture: null, compareAlgorithm: "cam02", compareReport: null, compareRevision: 0,
  compareQueue: Promise.resolve(),
};
const labels = {
  rejected: "Калибровка отклонена", not_ready: "Требуется ручная проверка",
  no_supported_arrows: "Нет достаточных признаков стрел", error: "Ошибка обработки",
  multiple_supported_targets: "Найдено несколько мишеней",
  face_cropped: "Мишень обрезана", no_consistent_complete_target: "Целая пятицветная мишень не подтверждена",
  low_face_sharpness: "Низкая резкость мишени", face_too_small: "Мишень слишком мала",
  invalid_manual_correspondences: "Проверьте порядок и геометрию четырёх точек",
  color_annuli_inconsistent: "Цветовые кольца расходятся с геометрией",
  ellipse_warp_is_approximate_scores_withheld: "Косой эллипс · очки недоступны",
  near_frontal_approximate: "Приблизительно фронтальная",
  approximate_only: "Приближённый эллипс", manual_assumptions: "Ручная гомография",
  supported_arc_geometry: "Геометрия по цветовым дугам",
  no_supported_arc_model: "Недостаточно совместимых цветовых дуг",
  insufficient_color_boundaries: "Недостаточно независимых цветовых границ",
  insufficient_arc_coverage: "Дуги видны в слишком узком диапазоне углов",
  severe_projective_geometry: "Слишком сильная перспектива или сжатие мишени",
  inconsistent_arc_fit: "Наблюдаемые дуги не согласуются с общей геометрией",
  weak_termination: "окончание прослеживается слабо",
  frame_clipped: "продолжение выходит из кадра",
  shaft_continues: "дальше виден тот же след",
  competing_continuations: "несколько возможных продолжений",
  widened_tail: "расширение на конце похоже на хвост",
  background_boundary_or_occlusion: "граница фона или перекрытие",
  bounded_shaft_overlap: "вход закрыт, границы перекрытия прослеживаются",
  overlap_without_direction: "направление у перекрытия неизвестно",
  no_clear_exit_from_overlap: "за перекрытием нет различимого участка фона",
  overlap_outside_supported_geometry: "область перекрытия выходит за проверенную геометрию",
  insufficient_scoring_geometry: "погрешность геометрии неизвестна",
  outside_target: "за пределами мишени",
  taper_and_local_mark: "сужение и локальный след у окончания",
  clean_cutoff: "узкая линия видимо заканчивается",
  opposite_tail_cue: "признак хвоста на другом конце",
  asymmetric_contact_cue: "локальный след и сужение у одного окончания",
  aligned_consistent_fragments: "фрагменты согласуются по оси, ширине и контрасту",
  single_fragment: "один фрагмент",
  unstable_width: "нестабильная ширина",
  line_fit_residual: "отклонение от общей прямой",
  no_balanced_strip: "нет полосы с двумя контрастными краями",
  duplicate_strip: "повтор того же следа",
  fragment_budget: "достигнут предел фрагментов",
  shape_mismatch: "расхождение направления или ширины",
  gap_too_long: "слишком большой разрыв",
  separate_overlapping_axes: "две оси различимы на перекрытии",
  axis_offset: "смещение осей",
  appearance_mismatch: "разный цвет или контраст",
  follows_printed_ring: "совпадение с печатным кольцом",
  short_or_weak_trace: "короткий или слабый след",
  track_budget: "достигнут предел трасс",
  independent_tail_anchor: "найден отдельный хвостовик",
  directed_visible_cutoff: "видно, где древко заканчивается на мишени",
  tail_axis_fit: "ось связана с хвостовиком",
  anchor_without_axis: "у хвостовика не прослеживается ось",
  competing_anchor: "один след претендует на несколько хвостовиков",
  assigned_to_tail_axis: "фрагмент уже связан с хвостовиком",
  unanchored_strip: "полоса без признаков отдельной стрелы",
  insufficient_contact_evidence: "место входа не различимо",
  native_visible_end: "видны оба края древка и бумага сразу за окончанием",
  last_strip_break: "последнее видимое окончание древка на уточнённой оси",
  native_no_supported_end: "на исходных пикселях не видно надёжного окончания",
  native_source_required: "для проверки входа CAM-05 загрузите исходный файл",
  physical_source_required: "для трассировки загрузите исходный файл",
  native_direction_unknown: "по форме древка и хвоста направление не определено",
  native_junction: "древко исчезает у пересечения с другой осью",
  native_paper_not_visible: "за окончанием не прослеживается фон бумаги",
  native_surface_transition: "окончание совпадает с границей фона",
  native_surface_texture: "след может принадлежать бумаге или тени",
  native_profile_unstable: "ширина или положение краёв нестабильны",
  native_competing_ends: "на оси есть несколько близких по опоре окончаний",
  native_shared_ending: "за одни и те же пиксели окончания спорят две оси",
  global_strip_assignment: "сопоставление найденных по всему кадру полос",
  native_physical_trace: "связанные участки древка",
  no_supported_paper_contact: "нет измеримой области контакта с бумагой",
  bounded_paper_contact: "контакт с бумагой ограничен наблюдаемой областью",
  outside_supported_geometry: "область вне проверенной геометрии",
  competing_associations: "есть конкурирующие продолжения древка",
  tail_only: "виден только хвостовик",
  attachment_only: "широкий след у хвостовика может принадлежать оперению",
  tail_anchor: "найден хвостовик",
  unoriented: "направление неизвестно",
};

const usesArcs = (algorithm) => algorithm === "cam02" || usesTracks(algorithm);
const usesTracks = (algorithm) => ["cam03", "cam04", "cam05", "cam06", "cam07"].includes(algorithm);
const usesOriginalPixels = (algorithm) => ["cam05", "cam06", "cam07", "cam09"].includes(algorithm);
const usesObservedPaths = (algorithm) => ["cam06", "cam07"].includes(algorithm);

function option(id, fallback = null) {
  const field = $(id);
  if (!field.checkValidity()) throw new Error(`Проверьте поле «${field.labels[0].textContent.trim()}».`);
  return field.value === "" ? fallback : Number(field.value);
}

function decodePng(data, dimensions) {
  if (typeof data !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data)) {
    throw new Error("В результате нет допустимого PNG.");
  }
  const header = atob(data.slice(22, 54));
  const dimension = (offset) => ((((header.charCodeAt(offset) * 256) +
    header.charCodeAt(offset + 1)) * 256 + header.charCodeAt(offset + 2)) * 256 + header.charCodeAt(offset + 3));
  if (header.slice(0, 8) !== "\x89PNG\r\n\x1a\n" || header.slice(12, 16) !== "IHDR" ||
      dimension(16) !== dimensions[0] || dimension(20) !== dimensions[1]) {
    throw new Error("Размер PNG расходится с описанием кадра.");
  }
  const image = new Image();
  image.src = data;
  return image.decode().then(() => image);
}

function project(matrix, [x, y]) {
  const [a, b, w] = matrix.map(([i, j, k]) => i * x + j * y + k);
  if (Math.abs(w) < 1e-12) return null;
  const point = [a / w, b / w];
  return point.every(Number.isFinite) ? point : null;
}

function workPoint(point) {
  const { original_size: full, work_size: work } = state.result.frame;
  return point.map((value, i) => (value + .5) * work[i] / full[i] - .5);
}

function validPoint(point, size = state.result.frame.original_size) {
  return Array.isArray(point) && point.length === 2 && point.every(
    (value, i) => Number.isFinite(value) && value >= 0 && value <= size[i] - 1);
}

function tuple(value, length) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function displayedPoint(event) {
  const rect = original.getBoundingClientRect();
  const full = state.result.frame.original_size;
  const fraction = [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
  return fraction.map((value, i) => Math.round(Math.max(0, Math.min(full[i] - 1, value * full[i] - .5)) * 100) / 100);
}

function polyline(context, points, color, width, dashed = false) {
  if (points.length < 2) return;
  context.beginPath();
  context.moveTo(...points[0]);
  for (const point of points.slice(1)) context.lineTo(...point);
  context.strokeStyle = color;
  context.lineWidth = width;
  context.setLineDash(dashed ? [3 * width, 3 * width] : []);
  context.stroke();
  context.setLineDash([]);
}

function mark(context, [x, y], color, label, size, diamond = false) {
  context.beginPath();
  if (diamond) {
    context.moveTo(x, y - size);
    context.lineTo(x + size, y);
    context.lineTo(x, y + size);
    context.lineTo(x - size, y);
    context.closePath();
  } else context.arc(x, y, size, 0, Math.PI * 2);
  context.lineWidth = size / 3;
  context.strokeStyle = color;
  context.stroke();
  if (!label) return;
  context.font = `bold ${size * 2.5}px system-ui`;
  context.lineWidth = size / 2;
  context.strokeStyle = "#141615";
  context.strokeText(label, x + size + 3, y - size);
  context.fillStyle = color;
  context.fillText(label, x + size + 3, y - size);
}

function draw(canvas, photo, isRectified, force = false) {
  const context = canvas.getContext("2d");
  if (!photo) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  canvas.width = photo.naturalWidth;
  canvas.height = photo.naturalHeight;
  context.drawImage(photo, 0, 0);
  if (!isRectified && !$("overlay").checked && !force && !state.mode && !state.drag) return;
  const result = state.result;
  const calibration = result.calibration;
  const hasGeometry = calibration.status === "calibrated";
  const radius = calibration.rectified_radius_px;
  const center = calibration.rectified_center_px;
  const onRectified = (point) => point.map((value, i) => center[i] + radius * value);
  const fromOriginal = (point) => {
    if (!isRectified) return workPoint(point);
    const mapped = project(calibration.original_to_normalized, point);
    return mapped && onRectified(mapped);
  };
  const scale = Math.max(1, canvas.width / 620);
  if (hasGeometry && $("rings").checked) {
    for (let ring = 1; ring <= 10; ring += 1) {
      const points = Array.from({ length: 97 }, (_, i) => {
        const angle = i * Math.PI / 48;
        const unit = [Math.cos(angle), Math.sin(angle)];
        if (isRectified) return onRectified(unit.map((value) => value * ring / 10));
        if (ring === 10) return workPoint(calibration.outline_original_px[i % 96]);
        const inner = project(calibration.normalized_to_work, unit.map((value) => value * ring / 10));
        return inner;
      }).filter(Boolean);
      const observed = !usesArcs(result.algorithm) && calibration.observed_color_boundary_radii.includes(ring / 10);
      polyline(context, points, observed ? "#dbea97" : "#b8bed094", scale, !observed);
    }
    const origin = isRectified ? center : workPoint(calibration.center_original_px);
    mark(context, origin, "#dbea97", "", 4 * scale);
  }
  if ($("arcs").checked) {
    const models = calibration.diagnostics?.hypotheses || [];
    (hasGeometry ? models.slice(0, 1) : models).forEach((model, index) => {
      context.fillStyle = ["#dbea97", "#a9aff5", "#e7a5ee", "#79dfce"][index];
      for (const ring of model.rings) {
        for (const point of ring.points_original_px) {
          const pixel = fromOriginal(point);
          if (pixel) context.fillRect(pixel[0] - scale, pixel[1] - scale, 2 * scale, 2 * scale);
        }
      }
    });
  }
  if (!isRectified && $("rejected").checked) {
    for (const part of result.shaft_diagnostics?.rejected_axes || []) {
      const ends = part.ends_original_px.map(workPoint);
      polyline(context, ends, "#fa9bae", 2.5 * scale, true);
      mark(context, ends[0], "#fa9bae", "×", 2.8 * scale);
    }
  }
  if ($("traces").checked) {
    const order = result.candidates.map((_, index) => index).filter((index) => index !== state.selected);
    if (state.selected !== null) order.push(state.selected);
    for (const index of order) {
      const candidate = result.candidates[index];
      const view = arrowView(candidate);
      const selected = index === state.selected;
      const name = `T${index + 1}`;
      const location = ({ original_px, normalized }) => isRectified ? onRectified(normalized) : workPoint(original_px);
      if (!isRectified) {
        const ends = candidate.shaft_ends.map(location);
        const weight = selected ? 3.8 : 2.2;
        const path = candidate.path_evidence;
        if (path) {
          for (const segment of path.observed_original_px) {
            const points = segment.map(workPoint);
            polyline(context, points, "#111820", (weight + 2) * scale);
            polyline(context, points, view.color, weight * scale);
          }
          path.gaps_original_px.forEach((gap, i) => {
            const color = path.gap_states[i] === "occluded" ? "#f0b9fc" : "#b9dfff";
            polyline(context, gap.map(workPoint), color, scale, true);
          });
          if (selected && result.algorithm === "cam07" && path.state === "ambiguous") {
            for (const option of candidate.shaft_diagnostics.association_alternatives.slice(0, 2)) {
              for (const segment of option.segments) polyline(context, segment.map(workPoint), "#f0b9fc", scale, true);
            }
          }
        } else {
          polyline(context, ends, "#111820", (weight + 2.8) * scale);
          polyline(context, ends, view.color, weight * scale, view.kind === "track");
        }
        const labelPoint = path && candidate.anchor_original_px ? workPoint(candidate.anchor_original_px) : ends[0];
        mark(context, labelPoint, view.color, name, (selected ? 5.2 : 4.3) * scale);
        if (selected && candidate.anchor_original_px) {
          mark(context, workPoint(candidate.anchor_original_px), view.color, "Хвост", 6 * scale, true);
        }
        if (!path && $("fragments").checked) {
          for (const part of candidate.fragments_original_px || []) polyline(context, part.map(workPoint), "#dbea97", 1.3 * scale);
        }
        const bounds = candidate.contact_localization?.bounds_original_px || candidate.contact_interval?.bounds_original_px;
        const corridor = bounds?.map(workPoint);
        if (corridor && selected) polyline(context, [...corridor, corridor[0]], view.color, 2.4 * scale, true);
      }
      if (selected) {
        for (const alt of candidate.entry_alternatives || []) {
          mark(context, location(alt), "#f0b9fc", "Возможный вход", 5 * scale, true);
        }
      }
      if (candidate.entry) mark(context, location(candidate.entry), view.color, isRectified ? name : "", 5.5 * scale);
    }
  }
  const alignment = result.scan?.reference_to_current_original;
  if (alignment) {
    for (const contact of result.scan.contacts) {
      const xy = project(alignment, contact.position_normalized);
      if (!xy || !validPoint(xy)) continue;
      const pixel = fromOriginal(xy);
      const range = contact.predicted_score_range;
      const suffix = range?.status === "bounded" ? (range.min === range.max ? ` · ≈${range.min}` : ` · ${range.min}–${range.max}`) : "";
      const stable = contact.status === "stable";
      if (pixel) mark(context, pixel, stable ? "#b9dfff" : "#f0b9fc", `С${contact.id}${suffix}`, 7 * scale, !stable);
    }
  }
  state.rows.forEach((row, index) => {
    const pixel = row.point ? fromOriginal(row.point) : null;
    if (pixel) mark(context, pixel, row.verified ? "#c9ef9c" : "#b9dfff", `${row.verified ? "✓" : "Р"}${index + 1}`, 6 * scale);
  });
  if (!isRectified) {
    state.marker.forEach((point, index) => mark(context, workPoint(point), "#f2a6f1", String(index + 1), 5 * scale));
    const roi = calibration.diagnostics?.selection?.roi_original_px;
    if (roi) {
      const [[a, b], [c, d]] = roi.map(workPoint);
      polyline(context, [[a, b], [c, b], [c, d], [a, d], [a, b]], "#dfb4ff", 1.5 * scale, true);
    }
    for (const point of state.roiDraft) mark(context, workPoint(point), "#dfb4ff", "", 4 * scale);
  }
}

function updateViews() {
  if (state.view === "review") {
    if (original.style) original.style.width = "";
    draw(original, state.photo, false);
    draw(rectified, state.rectPhoto, true);
  } else {
    drawTruth();
  }
}

function refresh() {
  const result = state.result;
  const canEdit = Boolean(result) && !state.busy;
  const scanMode = $("algorithm").value === "cam09" && state.view === "review";
  $("scan-controls").hidden = !scanMode;
  $("scan-reset").disabled = state.busy;
  const scan = result?.scan;
  const scanCounts = scan?.counts;
  const registration = {
    reference: "Опорный кадр", registered: "Ракурс совмещён", duplicate_frame: "Повтор кадра",
    weak_calibration: "Слабая калибровка", frame_calibration_rejected: "Калибровка отклонена",
    insufficient_paper_texture: "Мало различимых деталей бумаги", paper_identity_unresolved: "Мишень не опознана",
    paper_alignment_unresolved: "Ракурс не совмещён", paper_alignment_disagrees_with_rings: "Совмещение расходится с кольцами",
  };
  $("scan-status").textContent = scanCounts
    ? `${registration[scan.registration_status]} · Новых ${scanCounts.new} · Стабильных ${scanCounts.stable} · Предварительных ${scanCounts.provisional} · Спорных в кадре ${scanCounts.ambiguous}`
    : state.scanId ? "Серия готова. Обработайте фото или кадры одного видео." : "";
  $("analyze").disabled = state.busy || !$("media").files.length;
  $("zoom").disabled = !state.photo;
  for (const id of ["media", "import", "algorithm"]) $(id).disabled = state.busy;
  for (const id of ["add", "add-hidden"]) $(id).disabled = !canEdit || state.rows.length >= 6;
  for (const id of ["reanalyze", "mark-corners", "reset", "export-manifest", "export-bundle", "export-overlay"]) {
    $(id).disabled = !canEdit;
  }
  $("apply-marker").disabled = !canEdit || state.marker.length !== 4 || !$("coplanar").checked;
  $("select-roi").disabled = !canEdit || !usesArcs($("algorithm").value);
  $("select-roi").textContent = state.mode === "roi" ? "Отменить выбор области" : "Выбрать область мишени";
  original.classList.toggle("editing", Boolean(state.mode));
  original.classList.toggle("dragging", canEdit && (state.mode !== null || !state.zoom && state.rows.some((row) => row.point)));
  if (!result) {
    refreshTruth();
    updateViews();
    return;
  }
  const { frame, calibration } = result;
  const measured = result.timing_ms.request_total ?? result.timing_ms.total;
  $("elapsed").textContent = `${(measured / 1000).toFixed(2).replace(".", ",")} с`;
  updateSummary();
  $("photo-empty").hidden = true;
  original.hidden = false;
  $("quality").textContent = labels[calibration.quality] || "Геометрия недоступна";
  const warnings = result.warnings.map((warning) => labels[warning] || warning);
  if (result.shaft_diagnostics?.contact_pixel_source === "working_only") {
    warnings.push(usesObservedPaths(result.algorithm) ? labels.physical_source_required : labels.native_source_required);
  }
  const synthetic = result.data_kind === "synthetic" ? "СИНТЕТИЧЕСКИЙ КАДР · " : "";
  const found = calibration.status === "calibrated" ? ["Кадр обработан"] : [labels[result.status]];
  if (frame.kind === "video") found.push(`кадр ${frame.index}, ${frame.nominal_timestamp_s.toFixed(3)} с`);
  if (!state.busy) $("status").textContent = [synthetic + (result.algorithm || "cam01").toUpperCase(), ...found, ...warnings].join(" · ");
  $("marker-status").textContent = state.mode === "marker" || state.marker.length ?
    `Отмечено ${state.marker.length} из 4` : "";
  $("roi-status").textContent = state.mode === "roi" ?
    (state.roiDraft.length ? "Отметьте противоположный угол области." : "Отметьте два противоположных угла вокруг нужной мишени.") :
    calibration.diagnostics?.selection ? "Использована выбранная область исходного кадра." : "";
  $("photo-instruction").textContent = state.mode === "roi" ? $("roi-status").textContent :
    state.mode === "marker" ? `Отметьте точки калибровки · ${state.marker.length} из 4` :
    state.mode !== null ? "Отметьте точку входа на фото. Esc — отмена." : "";
  refreshTruth();
  updateViews();
}

function renderDiagnostics(calibration) {
  const list = $("diagnostics");
  list.replaceChildren();
  for (const [i, model] of (calibration.diagnostics?.hypotheses || []).entries()) {
    const line = document.createElement("p");
    const rings = model.rings.map((ring) => {
      const suffix = ring.supported ? "" : " · мало опоры";
      return `${Math.round(ring.radius * 200)} мм: ${ring.sectors.length}/${ring.sectors_visible}${suffix}`;
    });
    const status = model.reason ? labels[model.reason] || model.reason : "дуги согласованы";
    line.textContent = `Модель ${i + 1} · ${status} · секторы с опорой / видимые, до 24 · ${rings.join(" | ")}.`;
    list.append(line);
  }
}

function renderTrackDiagnostics(result) {
  const active = usesTracks(result.algorithm) && Boolean(result.shaft_diagnostics);
  $("track-details").hidden = !active;
  $("fragment-control").hidden = !active || usesObservedPaths(result.algorithm);
  $("rejected-control").hidden = !result.shaft_diagnostics?.rejected_axes?.length;
  const container = $("track-diagnostics");
  container.replaceChildren();
  if (!active) return;
  const diagnosis = result.shaft_diagnostics;
  const totals = document.createElement("p");
  const parts = [`Линейные предложения ${diagnosis.line_proposals}`, `Фрагменты с опорой ${diagnosis.supported_fragments}`];
  if (diagnosis.anchor_candidates !== undefined) parts.push(`Кандидаты в хвостовики ${diagnosis.anchor_candidates}`,
    `Направления у хвостовиков ${diagnosis.anchor_rays}`, `Оси с хвостовиком ${diagnosis.anchored_axes}`,
    `Оси без хвостовика ${diagnosis.shaft_only_axes}`);
  totals.textContent = parts.join(" · ");
  const filters = Object.entries(diagnosis.rejection_events).map(([reason, count]) => `${labels[reason] || reason} (${count})`);
  container.append(totals);
  if (filters.length) {
    const report = document.createElement("p");
    report.textContent = `Срабатывания фильтров · ${filters.join(" · ")}`;
    container.append(report);
  }
  if (result.algorithm === "cam05") {
    const note = document.createElement("p");
    note.textContent = diagnosis.contact_pixel_source === "original"
      ? "Оси определены как в CAM-04. Окончания проверены по исходным пикселям. Пунктир вокруг выбранного входа показывает область неопределённости."
      : labels.native_source_required;
    container.append(note);
  }
  if (usesObservedPaths(result.algorithm)) {
    const note = document.createElement("p");
    note.textContent = diagnosis.contact_pixel_source === "original"
      ? (result.algorithm === "cam07"
        ? "Сплошные отрезки показывают видимые участки. Пунктир показывает разрывы и варианты выбранной неоднозначной трассы."
        : "Сплошные отрезки показывают видимые участки. Сиреневый пунктир отмечает перекрытие, голубой — разрыв без видимого древка.")
      : labels.physical_source_required;
    container.append(note);
  }
  result.candidates.forEach((candidate, i) => {
    const detail = candidate.shaft_diagnostics;
    const line = document.createElement("p");
    const stateLabel = { hypothesis: "гипотеза входа", ambiguous: "направление неоднозначно",
      occluded: "вход закрыт", unresolved: "вход не найден" };
    const reasons = detail.end_reasons.map((reason) => labels[reason] || reason);
    const entry = detail.entry_reason ? ` · ${labels[detail.entry_reason] || detail.entry_reason}` : "";
    const extended = detail.continued_beyond_seed ? " · найдено продолжение за фрагментами" : "";
    const gap = detail.max_gap_work_px > 0 ? ` · разрыв ${detail.max_gap_work_px.toFixed(1)} раб. px` : "";
    const ring = isScore(detail.estimated_center_ring) ? ` · кольцо в точке ≈ ${detail.estimated_center_ring}, с габаритом ≈ ${detail.estimated_score_at_point}` : "";
    line.textContent = `Т${i + 1} · ${stateLabel[detail.entry_state]}${entry}${ring} · ${labels[detail.merge_reason]} (${detail.fragment_count})${gap}${extended} · концы ${reasons.join(" / ")}`;
    container.append(line);
    if (result.algorithm === "cam07" && detail.association_gap_px != null) {
      const evidence = document.createElement("p");
      evidence.textContent = `Т${i + 1} · от хвостовика до первого видимого участка ${Math.round(detail.association_gap_px)} px · вариантов трассы ${detail.association_alternatives.length}`;
      container.append(evidence);
    }
    if (usesObservedPaths(result.algorithm) && Array.isArray(detail.local_attachment_support) && detail.local_attachment_support.length) {
      const evidence = document.createElement("p");
      evidence.textContent = `Т${i + 1} · ширина опоры у хвостовика ${detail.local_attachment_support
        .map((part) => Math.round(part.width_px)).join(", ")} px · вариантов трассы ${detail.association_alternatives?.length || 0}`;
      container.append(evidence);
    }
    if (detail.contact_review?.length) {
      const review = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = `Проверка окончаний Т${i + 1}`;
      review.append(summary);
      for (const option of detail.contact_review) {
        const observation = document.createElement("p");
        observation.textContent = [labels[option.verdict] || option.verdict,
          `края видны на ${option.paired_sections} сечениях`, `бумага различима на ${option.paper_sections} сечениях`,
          `ширина около ${Math.round(option.width_px)} пикселей`, option.at_crossing ? "рядом с пересечением осей" : ""].filter(Boolean).join(" · ");
        review.append(observation);
      }
      container.append(review);
    }
  });
}

function labeledInput(parent, title, type, value, onChange, limits = {}) {
  const label = document.createElement("label");
  label.textContent = title;
  const input = document.createElement("input");
  input.type = type;
  Object.assign(input, limits);
  if (type === "checkbox") input.checked = value;
  else input.value = value ?? "";
  input.addEventListener("change", () => onChange(input));
  label.append(input);
  parent.append(label);
}

function button(parent, title, action) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = title;
  control.addEventListener("click", action);
  parent.append(control);
  return control;
}

function approximateMark(point) {
  const { calibration, score_rule: rule } = state.result;
  if (!point || !calibration.scoring_eligible || !rule || !Array.isArray(rule.ring_radii)) return null;
  const normalized = project(calibration.original_to_normalized, point);
  if (!normalized) return null;
  const distance = Math.hypot(...normalized);
  const edge = Math.max(0, distance - rule.shaft_radius);
  const ring = rule.ring_radii.findIndex((radius) => edge <= radius + rule.epsilon);
  const uncertainty = calibration.uncertainty_normalized;
  const review = uncertainty === null || rule.ring_radii.some((radius) =>
    Math.abs(distance - radius - rule.shaft_radius) <= uncertainty + rule.epsilon);
  const cut = ring >= 0 && distance > rule.ring_radii[ring] + rule.epsilon;
  return `≈ ${ring < 0 ? "M" : 10 - ring}${cut ? " · габарит" : ""}${review ? " · проверить границу" : ""}`;
}

function editRows() {
  const parent = $("annotations");
  parent.replaceChildren();
  const size = state.result.frame.original_size;
  state.rows.forEach((row, index) => {
    const item = document.createElement("div");
    item.className = "annotation";
    const label = document.createElement("strong");
    const linked = row.sourceTrack ? state.result.candidates.findIndex((candidate) => trackKey(candidate) === row.sourceTrack) : -1;
    label.textContent = `${linked >= 0 ? `T${linked + 1}` : `Р${index + 1}`} · ${row.verified ? "проверено вручную" : "черновик"}`;
    label.className = row.verified ? "verified" : "draft";
    item.append(label);
    const prediction = approximateMark(row.point);
    if (prediction) {
      const estimate = document.createElement("span");
      estimate.textContent = prediction;
      estimate.className = "subtle";
      item.append(estimate);
    }
    if (row.point) {
      ["X", "Y"].forEach((axis, i) => {
        labeledInput(item, axis + " · px", "number", row.point[i], (input) => {
          if (input.checkValidity() && input.value !== "") {
            row.point[i] = Number(input.value);
            row.verified = false;
          }
          editRows();
        }, { min: 0, max: size[i] - 1, step: "any" });
      });
    } else {
      button(item, "Отметить координаты", () => {
        state.mode = index;
        refresh();
      });
    }
    labeledInput(item, "Очки вручную", "number", row.score, (input) => {
      if (input.checkValidity()) {
        row.score = input.value === "" ? null : Number(input.value);
        row.verified = false;
      }
      editRows();
    }, { min: 0, max: 10, step: 1 });
    labeledInput(item, "Сверено", "checkbox", row.verified, (input) => {
      row.verified = input.checked && (Boolean(row.point) || row.score !== null);
      editRows();
    });
    button(item, "Удалить", () => {
      state.rows.splice(index, 1);
      state.mode = null;
      editRows();
    });
    parent.append(item);
  });
  renderPredictions();
  refresh();
}

function isScore(value) {
  return Number.isInteger(value) && value >= 0 && value <= 10;
}

function trackKey(candidate) {
  if (candidate.path_evidence && candidate.anchor_original_px) return JSON.stringify(["tail", candidate.anchor_original_px]);
  return JSON.stringify(candidate.shaft_ends.map(({ original_px }) => original_px));
}

function trackRow(candidate) {
  const key = trackKey(candidate);
  return state.rows.find((row) => row.sourceTrack === key);
}

function draftArrow(candidate, value = null, entry = null) {
  if (state.busy) return;
  const sourceTrack = trackKey(candidate);
  const point = entry?.original_px.slice() ?? null;
  if (point && !validPoint(point)) return;
  const existing = trackRow(candidate);
  if (existing) {
    if (value !== null && value !== existing.score) Object.assign(existing, { score: value, verified: false });
    if (point && (!existing.point || existing.point.some((v, i) => point[i] !== v))) {
      Object.assign(existing, { point, verified: false });
    }
  } else {
    if (state.rows.length >= 6) return;
    state.rows.push({ point, score: value, verified: false, sourceTrack });
  }
  state.mode = null;
  editRows();
  $("annotations").children[state.rows.findIndex((row) => row.sourceTrack === sourceTrack)]?.scrollIntoView?.({ block: "nearest" });
}

function arrowView(candidate) {
  const row = trackRow(candidate);
  const range = candidate.predicted_score_range;
  const estimate = candidate.predicted_score;
  const alternative = candidate.entry_alternatives?.length || candidate.contact_interval?.status === "bounded" ||
    ["native_competing_ends", "native_shared_ending"].includes(candidate.contact_interval?.reason);
  const diagnostic = candidate.shaft_diagnostics;
  const reason = labels[candidate.contact_interval?.reason || diagnostic?.entry_reason || range?.reason] ||
    (candidate.entry ? "видна предполагаемая точка входа" : alternative ? "есть несколько возможных входов" : "видно древко, место входа неясно");
  const score = range?.status === "bounded" ? (range.min === range.max ? `≈ ${range.max}` : `${range.min}–${range.max}`) :
    isScore(estimate?.points) ? `≈ ${estimate.points}` : "Неизвестно";
  if (row?.verified) return { kind: "verified", label: "✓ Проверено", color: "#c9ef9c",
    score: row.score ?? approximateMark(row.point) ?? "Неизвестно",
    reason: row.score === null ? "Точка проверена вручную" : "Очки введены и сверены вручную" };
  if (candidate.contact_evidence?.ambiguous) return {
    kind: "alternative", label: "◇ Неоднозначно", color: "#f0b9fc", score: "Неизвестно",
    reason: "К этому окончанию подходят разные направления",
  };
  if (candidate.contact_evidence) return { kind: "candidate", label: "○ Локальная гипотеза", color: "#ffce80",
    score, reason: "Короткий участок и переход к бумаге. Очки зависят от того, является ли это входом." };
  if (candidate.entry) return { kind: "candidate", label: "○ Оценка входа", color: "#ffce80", score,
    reason: range?.status === "bounded" && range.min !== range.max ? `${reason} · очки у границы кольца` : reason };
  if (candidate.path_evidence && range?.status === "bounded") {
    return { kind: "alternative", label: range.min === range.max ? "Оценка кольца" : "Диапазон очков",
      color: "#f0b9fc", score, reason };
  }
  if (alternative) {
    return { kind: "alternative", label: "◇ Неоднозначно", color: "#f0b9fc", score, reason };
  }
  const label = { tail_only: "Хвостовик", attachment_only: "Опора у хвостовика",
    ambiguous: "Трасса неоднозначна" }[candidate.path_evidence?.state];
  return { kind: "track", label: label || "– – Вход неизвестен", color: "#b9dfff", score, reason };
}

function updateSummary() {
  const candidates = state.result.candidates;
  const contactMode = state.result.algorithm === "cam09";
  const expected = !contactMode && $("expected").validity.valid && $("expected").value !== "" ? Number($("expected").value) : null;
  const represented = new Set(candidates.map(trackKey));
  const extras = state.rows.filter((row) => !row.sourceTrack);
  const unlinked = state.rows.filter((row) => row.sourceTrack && !represented.has(row.sourceTrack)).length;
  const verified = state.rows.filter((row) => row.verified).length;
  const count = candidates.length + extras.length;
  const localized = candidates.filter((candidate) =>
    candidate.entry && !candidate.contact_evidence?.ambiguous ||
    !candidate.path_evidence && candidate.contact_interval?.status === "bounded" || trackRow(candidate)?.point).length +
    extras.filter((row) => row.point).length;
  let unknown = 0, subtotal = 0, exact = 0, estimated = false, min = 0, max = 0;
  const include = (low, high, manual) => {
    if (!isScore(low) || !isScore(high)) {
      unknown += 1;
      return;
    }
    min += low;
    max += high;
    if (low === high) {
      exact += 1;
      subtotal += low;
      estimated ||= !manual;
    }
  };
  for (const candidate of candidates) {
    const row = trackRow(candidate);
    const range = candidate.predicted_score_range;
    if (row?.verified && row.score !== null) include(row.score, row.score, true);
    else if (!contactMode && range?.status === "bounded" && !(row?.verified && row.point)) include(range.min, range.max, false);
    else include(null, null, false);
  }
  for (const row of extras) include(row.verified ? row.score : null, row.verified ? row.score : null, true);
  const missing = expected === null ? 0 : Math.max(0, expected - count);
  $("result-stats").hidden = false;
  $("detected").textContent = `${candidates.length}${expected === null ? "" : ` / ${expected}`}`;
  $("localized").textContent = String(localized);
  $("unresolved").textContent = String(count - localized);
  $("unknown").textContent = String(unknown + missing);
  const rangeOnly = !exact && count > unknown;
  $("subtotal-label").textContent = rangeOnly ? "Диапазон оценённой части" :
    estimated ? "Оценка известной части" : "Известная часть";
  $("subtotal").textContent = exact ? `${estimated ? "≈ " : ""}${subtotal}` : rangeOnly ? `${min}–${max}` : "—";
  const notes = [`Проверено вручную ${verified}`];
  if (extras.length) notes.push(`добавлено вручную ${extras.length}`);
  if (unlinked) notes.push(`разметок с прежними осями ${unlinked}`);
  if (missing) notes.push(`до ожидаемого числа не хватает ${missing}`);
  if (expected !== null && count > expected) notes.push(`кандидатов сверх ожидания ${count - expected}`);
  $("summary").textContent = notes.join(" · ");
  const series = $("series-prediction");
  series.hidden = contactMode || !count;
  series.textContent = !unknown && !unlinked && (expected === null || expected === count)
    ? `${estimated || min !== max ? "Оценка суммы" : "Сумма"}${expected === null ? " по указанным стрелам" : ""} · ${min === max ? min : `${min}–${max}`}`
    : "Сумма неизвестна";
}

function selectArrow(index, focus = false) {
  if (state.busy || !state.result?.candidates[index]) return;
  state.selected = index;
  renderPredictions();
  if (focus) $("predictions").children[index]?.children[0]?.focus?.({ preventScroll: true });
  $("selection-status").textContent = `Выбрана T${index + 1}. На фото выделена её ось.`;
  updateViews();
  if (state.zoom && focus) {
    const stage = $("photo-stage");
    const [x, y] = workPoint(state.result.candidates[index].shaft_ends[0].original_px);
    stage.scrollTo?.({ left: x - stage.clientWidth / 2, top: y - stage.clientHeight / 2 });
  }
  if (focus) $("photo-stage").scrollIntoView?.({ block: "nearest" });
}

function renderPredictions() {
  const container = $("predictions");
  container.replaceChildren();
  const addText = (parent, tag, className, value) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = value;
    parent.append(node);
  };
  state.result.candidates.forEach((candidate, index) => {
    const view = arrowView(candidate);
    const selected = index === state.selected;
    const card = document.createElement("div");
    card.className = `arrow-card ${selected ? "selected" : ""}`;
    const control = button(card, "", () => selectArrow(index, true));
    control.className = `arrow-select ${view.kind}`;
    control.setAttribute("aria-expanded", String(selected));
    addText(control, "strong", "arrow-number", `T${index + 1}`);
    addText(control, "span", "kind", view.label);
    addText(control, "strong", "score", view.score);
    addText(control, "span", "reason", view.reason);
    if (selected) {
      const actions = document.createElement("div");
      actions.className = "arrow-actions";
      const hasRange = candidate.predicted_score_range?.status === "bounded";
      const path = candidate.path_evidence;
      const parts = [candidate.anchor_original_px ? "Хвостовик" : null, !path || path.observed_original_px.length ? "Участки древка" : null,
        candidate.entry ? "Предполагаемый вход" : candidate.contact_interval?.status === "bounded" ? "Область входа" : null];
      addText(actions, "p", "subtle", parts.filter(Boolean).join(" · "));
      if (!candidate.entry) addText(actions, "p", "subtle", "Смените ракурс, чтобы проверить место входа.");
      const row = document.createElement("div");
      row.className = "actions";
      if (candidate.entry) button(row, "Точка в черновик", () => draftArrow(candidate, null, candidate.entry));
      else if (hasRange) {
        for (const value of candidate.predicted_score_range.possible_scores) {
          button(row, `${value} в черновик`, () => draftArrow(candidate, value));
        }
      }
      (candidate.entry_alternatives || []).forEach((alt, i) => {
        button(row, `Гипотеза ${i + 1} в черновик`, () => draftArrow(candidate, null, alt));
      });
      button(row, "Ввести очки вручную", () => draftArrow(candidate));
      actions.append(row);
      card.append(actions);
    }
    container.append(card);
  });
}

function validScoreRange(range) {
  if (range?.status === "unknown") return typeof range.reason === "string";
  return range?.status === "bounded" && isScore(range.min) && isScore(range.max) && range.min <= range.max &&
    Array.isArray(range.possible_scores) && range.possible_scores.length === range.max - range.min + 1 &&
    range.possible_scores.every((value, i) => value === range.min + i);
}

async function showResult(result, preserve = false, annotations = []) {
  if (result?.status === "error") throw new Error(result.errors.join(" · "));
  const frame = result?.frame;
  const dimensions = frame?.work_size;
  const size = frame?.original_size;
  if (result?.schema_version !== 1 || !Array.isArray(dimensions) || dimensions.length !== 2 ||
      !dimensions.every((v) => Number.isInteger(v) && v >= 1 && v <= 1280) ||
      !Array.isArray(size) || size.length !== 2 || !size.every((v) => Number.isInteger(v) && v >= 32 && v <= 8192) ||
      !Array.isArray(result.candidates) || result.candidates.length > 24 ||
      !Array.isArray(result.warnings) || !result.calibration || !result.counts || !result.target ||
      !Number.isFinite(result.timing_ms?.request_total ?? result.timing_ms?.total) ||
      frame.work_sha256 !== undefined &&
        (typeof frame.work_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(frame.work_sha256)) ||
      !["photo", "video"].includes(frame.kind) || frame.kind === "video" && !Number.isFinite(frame.nominal_timestamp_s)) {
    throw new Error("Несовместимый JSON Vision Lab.");
  }
  const cam03 = usesTracks(result.algorithm);
  const contact = (point) => tuple(point?.normalized, 2) && tuple(point.original_px, 2);
  for (const candidate of result.candidates) {
    if (!Array.isArray(candidate?.shaft_ends) || candidate.shaft_ends.length !== 2 ||
        candidate.shaft_ends.some((point) => cam03 || result.algorithm === "cam09" ?
          point?.normalized !== null || !validPoint(point.original_px, size) : !contact(point)) ||
        candidate.entry && !contact(candidate.entry) ||
        candidate.anchor_original_px !== undefined && !validPoint(candidate.anchor_original_px, size)) {
      throw new Error("Некорректная геометрия кандидатов.");
    }
    if (cam03) {
      const detail = candidate.shaft_diagnostics;
      if (!Array.isArray(candidate.fragments_original_px) || candidate.fragments_original_px.length > 16 ||
          candidate.fragments_original_px.some((part) => !Array.isArray(part) || part.length !== 2 ||
            part.some((point) => !validPoint(point, size))) ||
          !Array.isArray(candidate.entry_alternatives) || candidate.entry_alternatives.length > 2 ||
          candidate.entry_alternatives.some((alt) => !contact(alt) || !validPoint(alt.original_px, size) ||
            typeof alt.reason !== "string") || !Array.isArray(detail?.end_reasons) ||
          detail.end_reasons.length !== 2 || detail.end_reasons.some((reason) => typeof reason !== "string") ||
          !["hypothesis", "ambiguous", "occluded", "unresolved"].includes(detail.entry_state) ||
          typeof detail.merge_reason !== "string" || !Number.isInteger(detail.fragment_count) ||
          detail.max_gap_work_px !== undefined && (!Number.isFinite(detail.max_gap_work_px) || detail.max_gap_work_px < 0)) {
        throw new Error("Некорректная диагностика кандидатов CAM-03.");
      }
      if (usesOriginalPixels(result.algorithm)) {
        const localized = candidate.contact_localization;
        const review = detail.contact_review;
        if (Boolean(localized) !== Boolean(candidate.entry) || localized &&
            (!validPoint(candidate.entry.original_px, size) ||
             !Array.isArray(localized.bounds_original_px) || localized.bounds_original_px.length !== 4 ||
             localized.bounds_original_px.some((point) => !validPoint(point, size)) ||
             !Array.isArray(localized.bounds_normalized) || localized.bounds_normalized.length !== 4 ||
             localized.bounds_normalized.some((point) => !tuple(point, 2))) ||
            !Array.isArray(review) || review.length > 5 || review.some((item) =>
              typeof item?.verdict !== "string" ||
              !Number.isInteger(item.paired_sections) || !Number.isInteger(item.paper_sections) ||
              !Number.isFinite(item.width_px) || !tuple(item.original_px, 2))) {
          throw new Error(`Некорректная проверка исходных пикселей CAM-${result.algorithm.slice(3)}.`);
        }
      }
      if (usesObservedPaths(result.algorithm)) {
        const path = candidate.path_evidence;
        const range = candidate.predicted_score_range;
        const scoreState = range?.status === "bounded" ? (range.min === range.max ? "exact" : "range") : "unknown";
        const segments = (value) => Array.isArray(value) && value.length <= 512 &&
          value.every((part) => Array.isArray(part) && part.length === 2 && part.every((point) => validPoint(point, size)));
        const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];
        if (!["observed", "ambiguous", "attachment_only", "tail_only"].includes(path?.state) ||
            !segments(path.observed_original_px) || !segments(path.gaps_original_px) ||
            path.gaps_original_px.length !== Math.max(0, path.observed_original_px.length - 1) ||
            path.gaps_original_px.some(([a, b], i) => !samePoint(a, path.observed_original_px[i][1]) ||
                !samePoint(b, path.observed_original_px[i + 1][0])) ||
            !Array.isArray(path.gap_states) || path.gap_states.length !== path.gaps_original_px.length ||
            path.gap_states.some((value) => !["occluded", "unobserved"].includes(value)) ||
            ["tail_only", "attachment_only"].includes(path.state) && path.observed_original_px.length ||
            path.state === "observed" && !path.observed_original_px.length ||
            result.algorithm === "cam07" && (!Array.isArray(detail.association_alternatives) ||
              detail.association_alternatives.length > 6 ||
              detail.association_alternatives.some((option) => !segments(option?.segments)) ||
              detail.association_gap_px != null && (!Number.isFinite(detail.association_gap_px) || detail.association_gap_px < 0)) ||
            candidate.score_state !== scoreState ||
            path.state !== "observed" && (candidate.entry || range?.status === "bounded")) {
          throw new Error(`Некорректная трасса CAM-${result.algorithm.slice(3)}.`);
        }
      }
      const interval = candidate.contact_interval;
      if (candidate.predicted_score_range !== undefined && !validScoreRange(candidate.predicted_score_range) ||
          candidate.predicted_score_range?.status === "bounded" && !candidate.entry && interval?.status !== "bounded" ||
          interval != null && (candidate.entry != null || candidate.predicted_score != null ||
            !["bounded", "unknown"].includes(interval.status) || typeof interval.reason !== "string" ||
            interval.status === "bounded" && (!Array.isArray(interval.bounds_original_px) ||
              interval.bounds_original_px.length !== 4 || interval.bounds_original_px.some((point) => !validPoint(point, size))) ||
            interval.status === "unknown" && (interval.bounds_original_px !== undefined ||
              candidate.predicted_score_range?.status === "bounded"))) {
        throw new Error("Некорректный диапазон входа CAM-03.");
      }
    }
  }
  if (result.algorithm === "cam09" && result.scan !== undefined) {
    const scan = result.scan;
    if (!scan || !["new", "stable", "provisional", "ambiguous"].every((key) => Number.isInteger(scan.counts?.[key])) ||
        !Array.isArray(scan.contacts) || scan.contacts.length > 24 ||
        scan.reference_to_current_original !== null && (!Array.isArray(scan.reference_to_current_original) ||
          scan.reference_to_current_original.length !== 3 || !scan.reference_to_current_original.every((row) => tuple(row, 3))) ||
        scan.contacts.some((item) => !Number.isInteger(item?.id) || !tuple(item.position_normalized, 2) ||
          !["provisional", "stable"].includes(item.status) || !validScoreRange(item.predicted_score_range))) {
      throw new Error("Некорректный результат накопления CAM-09.");
    }
  }
  const series = result.predicted_series_score_range;
  if (cam03 && series !== undefined) {
    const ranges = result.candidates.map((candidate) => candidate.predicted_score_range).filter((range) => range?.status === "bounded");
    const complete = ranges.length > 0 && ranges.length === result.candidates.length;
    if (series?.status !== (complete ? "bounded" : "unknown") || series.bounded_tracks !== ranges.length ||
        series.unknown_tracks !== result.candidates.length - ranges.length ||
        series.min !== (complete ? ranges.reduce((sum, range) => sum + range.min, 0) : null) ||
        series.max !== (complete ? ranges.reduce((sum, range) => sum + range.max, 0) : null)) {
      throw new Error("Некорректный диапазон суммы CAM-03.");
    }
  }
  const calibration = result.calibration;
  if (cam03 && calibration.status === "calibrated") {
    const shaft = result.shaft_diagnostics;
    if (!Number.isInteger(shaft?.line_proposals) || !Number.isInteger(shaft.supported_fragments) ||
        !shaft.rejection_events || typeof shaft.rejection_events !== "object" ||
        Object.keys(shaft.rejection_events).length > 32 ||
        Object.values(shaft.rejection_events).some((value) => !Number.isInteger(value) || value < 0)) {
      throw new Error("Некорректная сводка стрел.");
    }
    if (shaft.rejected_axes !== undefined && (!Array.isArray(shaft.rejected_axes) || shaft.rejected_axes.length > 32 ||
        shaft.rejected_axes.some((item) => typeof item?.reason !== "string" ||
          !Array.isArray(item.ends_original_px) || item.ends_original_px.length !== 2 ||
          item.ends_original_px.some((point) => !validPoint(point, size))))) {
      throw new Error("Некорректная диагностика отклонённых следов.");
    }
  }
  const diagnostics = calibration.diagnostics;
  if (diagnostics && (
      !Array.isArray(diagnostics.hypotheses) || diagnostics.hypotheses.length > 4 ||
      diagnostics.hypotheses.some((model) => !Array.isArray(model?.rings) || model.rings.length !== 4 ||
        model.rings.some((ring) => !Number.isFinite(ring?.radius) || !Array.isArray(ring.sectors) ||
          ring.sectors.length > 24 || !Number.isInteger(ring.sectors_visible) ||
          !Array.isArray(ring.points_original_px) || ring.points_original_px.length > 144 ||
          ring.points_original_px.some((point) => !tuple(point, 2)))) ||
      diagnostics.selection && (!Array.isArray(diagnostics.selection.roi_original_px) ||
        diagnostics.selection.roi_original_px.length !== 2 ||
        diagnostics.selection.roi_original_px.some((point) => !validPoint(point, size))))) {
    throw new Error("Некорректная диагностика цветовых дуг.");
  }
  const matrix = (value) => Array.isArray(value) && value.length === 3 && value.every((row) => tuple(row, 3));
  if (calibration.status === "calibrated" &&
      (!Array.isArray(calibration.outline_original_px) || calibration.outline_original_px.length !== 96 ||
       !calibration.outline_original_px.every((point) => tuple(point, 2)) ||
       !Array.isArray(calibration.observed_color_boundary_radii) || !matrix(calibration.normalized_to_work) ||
       !matrix(calibration.original_to_normalized) || !tuple(calibration.center_original_px, 2) ||
       !tuple(calibration.rectified_center_px, 2) || !Number.isFinite(calibration.rectified_radius_px))) {
    throw new Error("Неполная геометрия калибровки.");
  }
  const [photo, rectPhoto] = await Promise.all([
    decodePng(result.assets?.frame_png, dimensions),
    calibration.status === "calibrated" ? decodePng(result.assets?.rectified_png, [512, 512]) : null,
  ]);
  if (!preserve) {
    state.rows = (Array.isArray(annotations) ? annotations : []).slice(0, 6).flatMap((annotation) => {
      if (!annotation || (annotation.original_px !== null && !validPoint(annotation.original_px, size))) return [];
      const score = isScore(annotation.manual_score) ? annotation.manual_score : null;
      const link = annotation.source_track_key;
      const sourceTrack = typeof link === "string" && link.length <= 256 ? link : null;
      return [{ point: annotation.original_px, score, verified: annotation.manually_verified === true &&
        (annotation.original_px !== null || score !== null), sourceTrack }];
    });
    state.marker = [];
    const marker = calibration.manual_marker;
    $("marker-coords").value = marker ? JSON.stringify(marker.target_normalized) : "";
    $("coplanar").checked = Boolean(marker);
  }
  state.result = result;
  rememberPrediction(result);
  state.photo = photo;
  state.rectPhoto = rectPhoto;
  state.mode = null;
  state.selected = null;
  $("selection-status").textContent = result.candidates.length ? "Выберите стрелу в списке или на фото." : "Стрелы на кадре не обнаружены.";
  state.roiDraft = [];
  $("algorithm").value = usesArcs(result.algorithm) ? result.algorithm : "cam01";
  $("synthetic").checked = result.data_kind === "synthetic";
  $("expected").value = result.expected_count ?? "";
  $("shaft").value = result.shaft_diameter_mm;
  $("export-status").textContent = "";
  renderDiagnostics(calibration);
  renderTrackDiagnostics(result);
  editRows();
}

function chooseFile() {
  const file = $("media").files[0];
  $("timestamp").disabled = !file || !/\.(mp4|mov|avi|m4v)$/i.test(file.name);
  if (!$("timestamp").disabled) $("input-options").open = true;
  $("timestamp").value = 0;
  refresh();
}

async function request(media, options, recalibrate, preview = false) {
  const params = new URLSearchParams({ options: JSON.stringify(options) });
  const response = await fetch(`/api/${preview ? "preview" : recalibrate ? "recalibrate" : "analyze"}?${params}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: media,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.errors?.join(" · ") || `Локальная ошибка ${response.status}`);
  return result;
}

async function task(action) {
  if (state.busy) return;
  state.busy = true;
  refresh();
  $("status").textContent = "Обработка локального кадра…";
  let issue = null;
  try {
    await action();
  } catch (error) {
    issue = error.message;
  } finally {
    state.busy = false;
    refresh();
    if (issue) $("status").textContent = issue;
  }
}

function options() {
  return { expected: option("expected"), shaft_mm: option("shaft", 6), synthetic: $("synthetic").checked,
    algorithm: $("algorithm").value };
}

function fillManifest(row) {
  $("path").value = row?.media_path || "";
  $("series").value = row?.physical_series_id || "";
  for (const id of ["session", "venue", "device"]) $(id).value = row?.[id] || "";
  $("url").value = row?.source?.url || "";
  $("permission").value = row?.source?.license_or_permission || "";
  $("truth-source").value = row?.ground_truth?.source || "";
  $("uncertainty").value = row?.ground_truth?.uncertainty || "";
  $("actual").value = row?.actual_expected_arrow_count ?? "";
  $("split").value = row?.split === "held-out" ? "held-out" : "dev";
}

$("media").addEventListener("change", chooseFile);
for (const id of ["overlay", "arcs", "rings", "traces", "fragments", "rejected"]) $(id).addEventListener("change", updateViews);
$("zoom").addEventListener("click", () => {
  state.zoom = !state.zoom;
  $("photo-stage").classList.toggle("zoomed", state.zoom);
  $("zoom").setAttribute("aria-pressed", String(state.zoom));
  $("zoom").textContent = state.zoom ? "По размеру окна" : "Увеличить";
  refresh();
});
document.getElementById("photo-stage").addEventListener("keydown", (event) => {
  if (state.view === "truth") {
    truthShortcut(event);
    return;
  }
  if (event.key !== "Escape" || state.mode === null) return;
  state.mode = null;
  state.roiDraft = [];
  refresh();
});
$("algorithm").addEventListener("change", () => {
  if (state.mode === "roi") state.mode = null;
  state.roiDraft = [];
  refresh();
});
$("scan-reset").addEventListener("click", () => {
  state.scanId = crypto.randomUUID();
  if (state.result) delete state.result.scan;
  refresh();
});
$("expected").addEventListener("input", refresh);
$("coplanar").addEventListener("change", refresh);
$("analyze").addEventListener("click", () => task(async () => {
  const file = $("media").files[0];
  const suffix = file.name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  const maximum = $("timestamp").disabled ? 24 : 180;
  if (!file.size || file.size > maximum * 1024 ** 2) throw new Error(`Размер файла должен быть от 1 байта до ${maximum} МиБ.`);
  const timestamp = $("timestamp").disabled ? 0 : option("timestamp", 0);
  const previous = state.result?.frame.id;
  const result = await request(file, { ...options(), suffix, timestamp,
    scan_id: $("algorithm").value === "cam09" ? state.scanId : undefined }, false);
  state.marker = [];
  $("coplanar").checked = false;
  await showResult(result, previous === result.frame.id);
  state.source = { file, suffix, timestamp };
  if (previous !== result.frame.id) {
    const sameMedia = $("path").value === file.name;
    $("actual").value = "";
    $("truth-source").value = "";
    $("uncertainty").value = "";
    if (!sameMedia) fillManifest(null);
    $("path").value = file.name;
  }
}));

$("import").addEventListener("change", () => task(async () => {
  const file = $("import").files[0];
  if (!file) return;
  try {
    if (file.size > 24 * 1024 ** 2) throw new Error("Результат превышает 24 МиБ.");
    const data = JSON.parse(await file.text());
    await showResult(data.result || data, false, data.annotations);
    state.source = null;
    fillManifest(data.manifest?.samples?.[0]);
    if (!$("path").value) $("path").value = state.result.frame.media_name || "";
  } finally {
    $("import").value = "";
  }
}));

async function recalibrate(marker, selection = null) {
  const previous = state.result;
  if (usesOriginalPixels($("algorithm").value) && state.source) {
    const { file, suffix, timestamp } = state.source;
    const result = await request(file, { ...options(), suffix, timestamp, marker, selection }, false);
    if (result.frame.id !== previous.frame.id || previous.frame.work_sha256 &&
        result.frame.work_sha256 !== previous.frame.work_sha256) {
      throw new Error("Пиксели повторно декодированного кадра изменились.");
    }
    await showResult(result, true);
    return;
  }
  const png = atob(previous.assets.frame_png.split(",")[1]);
  const image = Uint8Array.from(png, (character) => character.charCodeAt(0));
  const result = await request(image, { ...options(), marker, selection, frame_id: previous.frame.id,
    original_size: previous.frame.original_size, work_sha256: previous.frame.work_sha256 }, true);
  const { work_sha256 } = result.frame;
  result.frame = { ...previous.frame };
  if (work_sha256) result.frame.work_sha256 = work_sha256;
  await showResult(result, true);
}

$("reanalyze").addEventListener("click", () => task(async () => {
  const calibration = state.result.calibration;
  const selection = usesArcs($("algorithm").value) ? calibration.diagnostics?.selection : null;
  await recalibrate(calibration.manual_marker, selection);
}));

$("select-roi").addEventListener("click", () => {
  state.mode = state.mode === "roi" ? null : "roi";
  state.roiDraft = [];
  refresh();
});
$("mark-corners").addEventListener("click", () => {
  state.mode = "marker";
  state.marker = [];
  refresh();
});
$("apply-marker").addEventListener("click", () => task(async () => {
  const target = JSON.parse($("marker-coords").value);
  if (!Array.isArray(target) || target.length !== 4 ||
      target.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))) {
    throw new Error("Введите четыре пары чисел в порядке отметок.");
  }
  const selection = usesArcs($("algorithm").value) ? state.result.calibration.diagnostics?.selection : null;
  await recalibrate({ image_original_px: state.marker, target_normalized: target, coplanar_verified: true }, selection);
}));
$("reset").addEventListener("click", () => task(async () => {
  await recalibrate(null);
  state.marker = [];
  $("coplanar").checked = false;
}));
$("add").addEventListener("click", () => {
  state.mode = "add";
  refresh();
});
$("add-hidden").addEventListener("click", () => {
  state.rows.push({ point: null, score: null, verified: false });
  state.mode = null;
  editRows();
});

function closestArrow(point, rect, size) {
  const toScreen = (p) => p.map((v, i) => (v - point[i]) * [rect.width, rect.height][i] / size[i]);
  const distance = (candidate) => {
    const segments = candidate.path_evidence?.observed_original_px || [candidate.shaft_ends.map((end) => end.original_px)];
    const distances = segments.map((segment) => {
      const [a, b] = segment.map(toScreen);
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const length = dx * dx + dy * dy;
      const t = length ? Math.min(1, Math.max(0, -(a[0] * dx + a[1] * dy) / length)) : 0;
      return Math.hypot(a[0] + t * dx, a[1] + t * dy);
    });
    const entry = candidate.entry ? Math.hypot(...toScreen(candidate.entry.original_px)) : Infinity;
    const anchor = candidate.path_evidence && candidate.anchor_original_px
      ? Math.hypot(...toScreen(candidate.anchor_original_px)) : Infinity;
    return Math.min(entry, anchor, ...distances);
  };
  let best = null, nearest = 14;
  state.result.candidates.forEach((candidate, index) => {
    const measured = distance(candidate);
    if (measured < nearest) {
      nearest = measured;
      best = index;
    }
  });
  return best;
}

original.addEventListener("pointerdown", (event) => {
  if (state.view !== "review") {
    truthPointerDown(event);
    return;
  }
  if (!state.result || state.busy || event.button !== 0) return;
  const point = displayedPoint(event);
  if (state.mode === "roi") {
    if (!state.roiDraft.length) {
      state.roiDraft = [point];
    } else {
      const first = state.roiDraft[0];
      const low = first.map((value, i) => Math.min(value, point[i]));
      const high = first.map((value, i) => Math.max(value, point[i]));
      if (high.some((value, i) => value - low[i] < 2)) return;
      state.roiDraft = [];
      state.mode = null;
      task(async () => {
        await recalibrate(null, { roi_original_px: [low, high] });
        state.marker = [];
        $("coplanar").checked = false;
      });
    }
  } else if (state.mode === "marker") {
    state.marker.push(point);
    if (state.marker.length === 4) state.mode = null;
  } else if (state.mode === "add" && state.rows.length < 6) {
    state.rows.push({ point, score: null, verified: false });
    state.mode = null;
    editRows();
  } else if (Number.isInteger(state.mode)) {
    Object.assign(state.rows[state.mode], { point, verified: false });
    state.mode = null;
    editRows();
  } else {
    const rect = original.getBoundingClientRect();
    const size = state.result.frame.original_size;
    const closest = state.rows.map((row, index) => [index, row.point ?
      Math.hypot((row.point[0] - point[0]) * rect.width / size[0], (row.point[1] - point[1]) * rect.height / size[1]) :
      Infinity]).sort((a, b) => a[1] - b[1])[0];
    if (closest && closest[1] < 15) {
      state.drag = { index: closest[0], pointer: event.pointerId, start: [event.clientX, event.clientY], moved: false };
      original.setPointerCapture(event.pointerId);
      const link = state.rows[closest[0]].sourceTrack;
      const index = state.result.candidates.findIndex((candidate) => trackKey(candidate) === link);
      if (index >= 0) selectArrow(index);
    } else if ($("overlay").checked && $("traces").checked) {
      const index = closestArrow(point, rect, size);
      if (index !== null) selectArrow(index);
    }
  }
  refresh();
});
original.addEventListener("pointermove", (event) => {
  if (state.view !== "review") {
    truthPointerMove(event);
    return;
  }
  if (state.drag?.pointer !== event.pointerId) return;
  const [x, y] = state.drag.start;
  if (!state.drag.moved && Math.hypot(event.clientX - x, event.clientY - y) < 3) return;
  state.drag.moved = true;
  Object.assign(state.rows[state.drag.index], { point: displayedPoint(event), verified: false });
  updateViews();
});
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
  original.addEventListener(name, (event) => {
    if (state.view !== "review") {
      truthPointerEnd(event, name === "pointerup");
      return;
    }
    if (!state.drag) return;
    state.drag = null;
    editRows();
  });
}

function manifest() {
  const read = (id) => $(id).value.trim();
  const result = state.result;
  const { frame, target } = result;
  const media = read("path");
  const series = read("series");
  const permission = read("permission");
  const truthSource = read("truth-source");
  const actual = option("actual");
  if (!media || !series || !permission || /^(\/|\\)|:|(^|[\\/])\.\.([\\/]|$)/.test(media)) {
    throw new Error("Укажите относительный путь к файлу, ID серии и разрешение.");
  }
  if (actual !== null && state.rows.length > actual) throw new Error("Разметок больше фактического числа стрел.");
  const verified = state.rows.some((row) => row.verified);
  if (verified && (actual === null || !truthSource)) {
    throw new Error("Для подтверждённых данных нужны фактическое число стрел и источник проверки.");
  }
  const hasTruth = verified || actual === 0 && Boolean(truthSource);
  const coordinates = [], scores = [];
  if (hasTruth) {
    for (let i = 0; i < actual; i += 1) {
      const row = state.rows[i];
      coordinates.push(row?.verified ? row.point : null);
      scores.push(row?.verified ? row.score : null);
    }
  }
  return { schema_version: 1, samples: [{
    media_path: media, format: `${frame.kind}/${media.split(".").pop().toLowerCase()}`,
    data_kind: result.data_kind, frame_id: frame.id, frame_index: frame.index, physical_series_id: series,
    session: read("session") || null, venue: read("venue") || null, device: read("device") || null,
    split: read("split"), declared_target_profile: target.profile, declared_target_diameter_mm: target.declared_diameter_mm,
    shaft_diameter_mm: result.shaft_diameter_mm,
    source: { url: read("url") || null, license_or_permission: permission,
      clip_timestamp_s: frame.kind === "video" ? frame.requested_timestamp_s : null },
    actual_expected_arrow_count: actual, verified_coordinates: hasTruth ? coordinates : null,
    verified_scores: hasTruth ? scores : null,
    ground_truth: { source: truthSource || null, uncertainty: read("uncertainty") || null,
      occluded: coordinates.flatMap((point, i) => point === null ? [i] : []) },
  }] };
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function saveJson(data, name) {
  download(new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" }), name);
}

$("export-manifest").addEventListener("click", () => {
  try {
    saveJson(manifest(), "vision-lab-manifest.json");
    $("export-status").textContent = "";
  } catch (error) {
    $("export-status").textContent = error.message;
  }
});
$("export-bundle").addEventListener("click", () => {
  let passport = null;
  try {
    passport = manifest();
    $("export-status").textContent = "";
  } catch (error) {
    $("export-status").textContent = `Кадр сохранён без паспорта. ${error.message}`;
  }
  const matrix = state.result.calibration.original_to_normalized;
  const annotations = state.rows.map(({ point, score, verified, sourceTrack }) => ({
    original_px: point, normalized: point && matrix ? project(matrix, point) : null,
    manual_score: score, manually_verified: verified && Boolean(passport),
    ...(sourceTrack ? { source_track_key: sourceTrack } : {}),
  }));
  saveJson({ schema_version: 1, result: state.result, manifest: passport, annotations }, "vision-lab-annotated.json");
});
$("export-overlay").addEventListener("click", () => {
  const canvas = document.createElement("canvas");
  draw(canvas, state.photo, false, true);
  const context = canvas.getContext("2d");
  context.font = "bold 15px system-ui";
  context.fillStyle = "#141615";
  context.fillRect(0, 0, canvas.width, 28);
  context.fillStyle = "#ecefea";
  const synthetic = state.result.data_kind === "synthetic" ? "СИНТЕТИКА · " : "";
  const legend = "T — ось · круг — оценка · ромб — возможный вход · ✓ — проверено";
  context.fillText(synthetic + legend, 8, 19);
  canvas.toBlob((blob) => {
    if (blob) download(blob, "vision-lab-overlay.png");
  }, "image/png");
});

const truthKind = "fableshot-ground-truth";
const truthMimeLimit = 2 * 1024 ** 2;
const algorithms = ["cam01", "cam02", "cam03", "cam04", "cam05", "cam06", "cam07"];
const contactLabels = { unmarked: "Не отмечен", observed: "Виден", hidden: "Скрыт", uncertain: "Неоднозначен" };
const spanLabels = { observed: "Виден", uncertain: "Сомнительный", extrapolated: "Предполагаемый" };
const truthInstructions = {
  nock: "Отметьте центр хвостовика. Если он не виден, выберите «2 Ось».",
  shaft: "Идите от хвоста к бумаге по центру видимого древка. После перекрытия начните новый участок.",
  contact: "Отметьте место, где древко входит в бумагу. Если точки не видно, укажите видимость в карточке.",
  edit: "Перетащите отметку выбранной стрелы или выберите её для правки X/Y.",
  pan: "Перетащите кадр для прокрутки. Нажмите «Увеличить», чтобы рассмотреть деталь.",
};
const truthMetaFields = {
  "truth-series": "physical_series_id", "truth-session": "session", "truth-split": "split",
  "truth-diameter": "shaft_diameter_mm", "truth-calibration": "calibration_notes", "truth-notes": "notes",
};
const truthFrameFields = ["media_sha256", "id", "kind", "index", "original_size", "nominal_timestamp_s"];

function frameIdentity(frame) {
  const hash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  if (!hash(frame?.media_sha256) || !hash(frame.id)) {
    throw new Error("Нужны SHA-256 исходного медиа и отпечаток кадра.");
  }
  const size = frame.original_size;
  const time = frame.nominal_timestamp_s ?? null;
  if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => Number.isInteger(n) && n >= 32 && n <= 8192) ||
      size[0] * size[1] > 16_000_000 || !Number.isInteger(frame.index) || frame.index < 0 || frame.index >= 144000 ||
      !["photo", "video"].includes(frame.kind) || frame.kind === "photo" && (frame.index !== 0 || time !== null) ||
      frame.kind === "video" && (!Number.isFinite(time) || time < 0 || time >= 600)) {
    throw new Error("Некорректный размер, индекс или таймкод исходного кадра.");
  }
  return Object.fromEntries(truthFrameFields.map((key) => [key, frame[key] ?? null]));
}

function identityKey(frame) {
  return JSON.stringify([frame.media_sha256, frame.id, frame.kind, frame.index, ...frame.original_size]);
}

function assertSameFrame(a, b) {
  if (identityKey(a) !== identityKey(b) || Math.abs((a.nominal_timestamp_s ?? 0) - (b.nominal_timestamp_s ?? 0)) > 1e-6) {
    throw new Error("Кадры не совпадают по SHA-256, размерам, отпечатку или таймкоду.");
  }
}

function fieldsAre(object, names) {
  return object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).length === names.length && names.every((name) => Object.hasOwn(object, name));
}

function validateTruth(doc, currentFrame) {
  if (!fieldsAre(doc, ["kind", "schema_version", "provenance", "frame", "inventory_complete", "metadata", "arrows"]) ||
      doc.kind !== truthKind || doc.schema_version !== 1 || doc.provenance !== "manual_independent" ||
      typeof doc.inventory_complete !== "boolean" || !fieldsAre(doc.frame, truthFrameFields)) {
    throw new Error("Ожидается независимый эталон Vision Lab версии 1.");
  }
  const frame = frameIdentity(doc.frame);
  assertSameFrame(frame, currentFrame);
  const text = (value) => typeof value === "string" && value.length <= 500;
  const metadata = doc.metadata;
  const optionalText = ["physical_series_id", "session", "calibration_notes", "notes"];
  if (!fieldsAre(metadata, [...optionalText, "split", "shaft_diameter_mm"]) ||
      !optionalText.every((key) => text(metadata[key])) || ![null, "dev", "held-out"].includes(metadata.split) ||
      metadata.shaft_diameter_mm !== null && (!Number.isFinite(metadata.shaft_diameter_mm) ||
        metadata.shaft_diameter_mm < 1 || metadata.shaft_diameter_mm > 20)) {
    throw new Error("Проверьте поля серии и калибровки эталона.");
  }
  if (!Array.isArray(doc.arrows) || doc.arrows.length > 6) throw new Error("В эталоне может быть до шести стрел.");
  const ids = new Set(), physicalIds = new Set();
  const point = (value) => validPoint(value, frame.original_size);
  for (const arrow of doc.arrows) {
    if (!fieldsAre(arrow, ["id", "physical_arrow_id", "nock", "spans", "contact", "score", "visibility"]) ||
        typeof arrow.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(arrow.id) || ids.has(arrow.id) ||
        !text(arrow.physical_arrow_id) || !text(arrow.visibility) || arrow.nock !== null && !point(arrow.nock)) {
      throw new Error("Некорректная стрела, хвостовик или повтор ID в эталоне.");
    }
    ids.add(arrow.id);
    const physical = arrow.physical_arrow_id.trim();
    if (physical && physicalIds.has(physical)) throw new Error("ID физической стрелы должен быть уникален в кадре.");
    if (physical) physicalIds.add(physical);
    const { contact, score, spans } = arrow;
    if (!fieldsAre(contact, ["state", "point"]) || !Object.hasOwn(contactLabels, contact.state) ||
        (contact.state === "observed" ? !point(contact.point) : contact.point !== null)) {
      throw new Error("Проверьте видимость и координату входа.");
    }
    if (!Array.isArray(spans) || spans.length > 2048 || spans.some((span, i) =>
      !fieldsAre(span, ["kind", "gap_before", "points"]) || !Object.hasOwn(spanLabels, span.kind) ||
      !(i ? [null, "occluded", "unobserved"] : [null]).includes(span.gap_before) ||
      !Array.isArray(span.points) || !span.points.length || span.points.length > 2048 || !span.points.every(point)) ||
      spans.reduce((count, span) => count + span.points.length, 0) > 2048) {
      throw new Error("Некорректная точка или тип участка оси.");
    }
    if (!fieldsAre(score, ["state", "value", "min", "max", "reason"]) || !text(score.reason) || !score.reason.trim() ||
        !["exact", "range", "unknown"].includes(score.state) ||
        (score.state === "exact" ? !isScore(score.value) : score.value !== null) ||
        (score.state === "range" ? !isScore(score.min) || !isScore(score.max) || score.min >= score.max :
          score.min !== null || score.max !== null)) {
      throw new Error("Проверьте очки, диапазон и источник или причину неизвестности.");
    }
  }
  return doc;
}

function newTruth(frame) {
  return { kind: truthKind, schema_version: 1, provenance: "manual_independent", frame, inventory_complete: false,
    metadata: { physical_series_id: "", session: "", split: null, shaft_diameter_mm: null, calibration_notes: "", notes: "" },
    arrows: [] };
}

function newTruthArrow(id) {
  return { id, physical_arrow_id: "", nock: null, spans: [], contact: { state: "unmarked", point: null },
    score: { state: "unknown", value: null, min: null, max: null, reason: "Не проверены" }, visibility: "" };
}

function truthDraft() {
  return state.truthFrame?.draft;
}

function selectedTruthArrow(draft = truthDraft()) {
  return draft?.doc.arrows.find((arrow) => arrow.id === draft.selected);
}

function truthDirty(draft) {
  return draft.scoreEdits.size > 0 || JSON.stringify(draft.doc) !== draft.saved;
}

function warnUnsavedTruth(event) {
  event.preventDefault();
  event.returnValue = "";
}

function syncTruthUnload() {
  if ([...state.truthDrafts.values()].some(truthDirty)) globalThis.addEventListener?.("beforeunload", warnUnsavedTruth);
  else globalThis.removeEventListener?.("beforeunload", warnUnsavedTruth);
}

function selectLabView(view) {
  if (state.busy || state.truthGesture || state.drag) return;
  state.view = view;
  state.mode = null;
  state.roiDraft = [];
  state.compareRevision++;
  state.compareReport = null;
  refresh();
  const file = $("media").files[0];
  if (view !== "review" && file && (file !== state.truthFrame?.source.file ||
      Number($("timestamp").value || 0) !== state.truthFrame?.source.timestamp)) {
    return task(openPickedFrame);
  }
  if (view === "compare" && !currentComparison()) {
    state.compareAlgorithm = predictionsHere()?.keys().next().value || state.compareAlgorithm;
  }
  if (view === "compare") refreshComparison();
}

async function openTruthFrame(preview, source) {
  if (preview?.schema_version !== 1) throw new Error("Несовместимый JSON исходного кадра.");
  const frame = frameIdentity(preview.frame);
  const key = identityKey(frame);
  const draft = state.truthDrafts.get(key);
  if (draft) assertSameFrame(frame, draft.doc.frame);
  const photo = await decodePng(preview.preview_png, frame.original_size);
  if (!draft) {
    const doc = newTruth(frame);
    state.truthDrafts.set(key, { doc, saved: JSON.stringify(doc), history: [], selected: null,
      tool: "nock", spanKind: "observed", segment: null, insertion: null, gap: null, point: "", scoreEdits: new Map() });
  }
  state.truthFrame = { frame, photo, source, draft: state.truthDrafts.get(key) };
  state.compareRevision++;
  state.compareReport = null;
  if (state.view === "review") {
    state.view = "truth";
    state.mode = null;
    state.roiDraft = [];
  }
  $("truth-status").textContent = draft ? "Черновик этого кадра восстановлен." : "";
  refreshTruthView();
  if (state.view === "compare") refreshComparison();
}

function pickedMedia() {
  const file = $("media").files[0];
  if (!file) throw new Error("Выберите локальный файл.");
  const suffix = file.name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  const video = /\.(mp4|mov|avi|m4v)$/.test(suffix);
  const maximum = video ? 180 : 24;
  if (!file.size || file.size > maximum * 1024 ** 2) throw new Error(`Размер файла должен быть от 1 байта до ${maximum} МиБ.`);
  return { file, suffix, timestamp: video ? option("timestamp", 0) : 0 };
}

function chooseOptions(id, choices, value) {
  const select = $(id);
  const items = choices.map(([key, title]) => {
    const item = document.createElement("option");
    item.value = key;
    item.textContent = title;
    return item;
  });
  select.replaceChildren(...items);
  select.value = value;
}

function truthPoints(arrow) {
  return [
    ...(arrow.nock ? [{ key: "nock", point: arrow.nock, name: "Хвостовик" }] : []),
    ...arrow.spans.flatMap((span, i) => span.points.map((point, j) => ({
      key: `s:${i}:${j}`, point, name: `Участок ${i + 1} · точка ${j + 1} · ${spanLabels[span.kind]}`,
    }))),
    ...(arrow.contact.point ? [{ key: "contact", point: arrow.contact.point, name: "Вход" }] : []),
  ];
}

function setTruthPoint(arrow, key, point) {
  if (key === "nock") arrow.nock = point;
  else if (key === "contact") arrow.contact = { state: point ? "observed" : "unmarked", point };
  else {
    const [, i, j] = key.split(":").map(Number);
    if (point) arrow.spans[i].points[j] = point;
    else {
      arrow.spans[i].points.splice(j, 1);
      if (!arrow.spans[i].points.length) arrow.spans.splice(i, 1);
      if (arrow.spans.length) arrow.spans[0].gap_before = null;
    }
  }
}

function truthScoreText(score) {
  if (score.state === "exact") return String(score.value);
  if (score.state === "range") return `${score.min}–${score.max}`;
  return "неизвестны";
}

function renderTruthScore(draft, arrow) {
  const current = draft.scoreEdits.get(arrow.id) || arrow.score;
  for (const key of ["state", "value", "min", "max", "reason"]) $(`truth-score-${key}`).value = current[key] ?? "";
  $("truth-score-saved").textContent = `В эталоне · ${truthScoreText(arrow.score)} · ${arrow.score.reason}`;
  $("truth-score-exact-field").hidden = current.state !== "exact";
  $("truth-score-min-field").hidden = $("truth-score-max-field").hidden = current.state !== "range";
  $("truth-score-reason-title").textContent = {
    unknown: "Причина неизвестности", exact: "Источник проверки", range: "Основание диапазона",
  }[current.state];
}

function renderTruthEditor(draft) {
  const { doc } = draft;
  const { arrows } = doc;
  const arrow = selectedTruthArrow(draft);
  const number = arrows.indexOf(arrow);
  $("truth-add").disabled = state.busy || arrows.length >= 6;
  $("truth-undo").disabled = state.busy || !draft.history.length;
  $("truth-undo").textContent = draft.history.at(-1)?.click ? "Отменить отметку" : "Отменить правку";
  $("truth-photo-steps").hidden = !arrow;
  $("truth-arrow-editor").hidden = !arrow;
  $("truth-complete").checked = doc.inventory_complete;
  for (const [id, key] of Object.entries(truthMetaFields)) $(id).value = doc.metadata[key] ?? "";
  const shafts = arrows.flatMap((a) => a.spans).filter((s) => s.kind === "observed").reduce((k, s) => k + s.points.length, 0);
  const otherDrafts = [...state.truthDrafts.values()].filter((entry) => entry !== draft && truthDirty(entry)).length;
  $("truth-counts").textContent =
    `Стрел ${arrows.length} · хвостов ${arrows.filter((a) => a.nock).length} · видимых точек оси ${shafts} · ` +
    `входов ${arrows.filter((a) => a.contact.point).length} · точных очков ${arrows.filter((a) => a.score.state === "exact").length} · ` +
    `диапазонов ${arrows.filter((a) => a.score.state === "range").length}` +
    (truthDirty(draft) ? " · Черновик в этой вкладке" : "") +
    (otherDrafts ? ` · Других черновиков в этой вкладке ${otherDrafts}` : "");
  if (!arrow) return;
  chooseOptions("truth-arrow", arrows.map((a, i) => [a.id, `Стрела ${i + 1}${a.physical_arrow_id ? ` · ${a.physical_arrow_id}` : ""}`]), arrow.id);
  $("truth-earlier").disabled = number <= 0;
  $("truth-later").disabled = number + 1 >= arrows.length;
  for (const tool of Object.keys(truthInstructions)) $(`truth-${tool}`).setAttribute("aria-pressed", String(draft.tool === tool));
  $("truth-span-tools").hidden = draft.tool !== "shaft";
  $("truth-break").hidden = draft.tool !== "shaft";
  $("truth-span-kind").value = draft.spanKind;
  $("truth-break").disabled = !arrow.spans.length || draft.segment === null && draft.gap !== null;
  $("truth-contact-state").value = arrow.contact.state;
  $("truth-visibility").value = arrow.visibility;
  $("truth-physical").value = arrow.physical_arrow_id;
  const points = truthPoints(arrow);
  if (!points.some(({ key }) => key === draft.point)) draft.point = points[0]?.key ?? "";
  chooseOptions("truth-point", points.map(({ key, name }) => [key, name]), draft.point);
  const chosen = points.find(({ key }) => key === draft.point)?.point;
  for (const [i, id] of ["truth-x", "truth-y"].entries()) {
    $(id).max = doc.frame.original_size[i] - 1;
    $(id).value = chosen?.[i] ?? "";
    $(id).disabled = !chosen;
  }
  $("truth-move").disabled = $("truth-remove-point").disabled = !chosen;
  $("truth-resume-span").disabled = !draft.point.startsWith("s:");
  renderTruthScore(draft, arrow);
}

function refreshTruth() {
  const review = state.view === "review";
  const comparing = state.view === "compare";
  const frame = state.truthFrame;
  const draft = truthDraft();
  for (const mode of ["review", "truth", "compare"]) {
    $(`mode-${mode}`).setAttribute("aria-pressed", String(state.view === mode));
    $(`mode-${mode}`).disabled = state.busy;
  }
  $("open-frame").disabled = state.busy || !$("media").files.length;
  $("analyze").hidden = !review;
  $("review-algorithm").hidden = !review;
  for (const id of ["result-bar", "review-panel", "review-overlay", "review-layers", "review-legend", "review-technical"]) $(id).hidden = !review;
  $("truth-panel").hidden = review || comparing;
  $("compare-panel").hidden = !comparing;
  $("truth-legend").hidden = review;
  $("prediction-legend").hidden = !comparing || !state.compareReport;
  $("truth-editor").hidden = !draft;
  $("truth-editor").inert = $("truth-photo-tools").inert = $("compare-tools").inert = state.busy;
  $("truth-photo-tools").hidden = review || comparing || !draft;
  $("compare-tools").hidden = !draft;
  const visible = review ? Boolean(state.photo) : Boolean(frame);
  $("photo-empty").hidden = visible;
  original.hidden = !visible;
  $("zoom").disabled = !visible;
  original.classList.toggle("truth-canvas", !review && Boolean(frame));
  original.classList.toggle("truth-pan", !review && (comparing || !draft?.selected || draft.tool === "pan"));
  if (review) {
    if (!state.result) $("photo-instruction").textContent = "";
    return;
  }
  const frameStatus = frame ? [frame.source.file.name, frame.frame.original_size.join(" × ") + " px",
    frame.frame.kind === "video" ? `кадр ${frame.frame.index} · ${frame.frame.nominal_timestamp_s.toFixed(3)} с` : ""]
    .filter(Boolean).join(" · ") : "Выберите локальный файл и нажмите «Открыть кадр». Для видео укажите время.";
  $("truth-frame-status").textContent = $("compare-frame-status").textContent = frameStatus;
  if (!state.busy && frame) {
    $("status").textContent = "Исходный кадр открыт";
    $("elapsed").textContent = "";
  }
  const arrow = selectedTruthArrow(draft);
  original.classList.toggle("editing", Boolean(arrow && !comparing && draft.tool !== "pan"));
  $("photo-instruction").textContent = !frame ? "" : comparing ? "Сплошная линия · эталон. Пунктир · результат CAM." :
    arrow ? truthInstructions[draft.tool] + " Клавиши на фото · N добавить · 1–3 шаг · Ctrl+Z отменить." :
      "Добавьте первую стрелу. Укажите только то, что можете подтвердить.";
  if (!draft) return;
  if (comparing) renderComparisonControls();
  else renderTruthEditor(draft);
}

function refreshTruthView() {
  refreshTruth();
  updateViews();
}

function editTruth(change, click = false) {
  const draft = truthDraft();
  if (state.busy || !draft) return;
  const before = structuredClone(draft.doc);
  const { selected, tool, spanKind, segment, insertion, gap, point } = draft;
  change(draft, selectedTruthArrow(draft));
  if (JSON.stringify(before) !== JSON.stringify(draft.doc)) {
    draft.history.push({ before, cursor: { selected, tool, spanKind, segment, insertion, gap, point }, click });
    if (draft.history.length > 40) draft.history.shift();
  }
  syncTruthUnload();
  $("truth-status").textContent = "";
  refreshTruthView();
}

function clearTruthTool(draft, tool = "edit") {
  Object.assign(draft, { tool, spanKind: "observed", segment: null, insertion: null, gap: null, point: "" });
}

function undoTruth() {
  const draft = truthDraft();
  if (!draft || state.busy || !draft.history.length) return;
  const { before, cursor, click } = draft.history.pop();
  Object.assign(draft, cursor, { doc: before });
  for (const id of draft.scoreEdits.keys()) {
    if (!before.arrows.some((a) => a.id === id)) draft.scoreEdits.delete(id);
  }
  $("truth-status").textContent = click ? "Отметка отменена." : "Правка отменена.";
  syncTruthUnload();
  refreshTruthView();
}

function newArrow() {
  if (truthDraft()?.doc.arrows.length >= 6) return;
  editTruth((draft) => {
    const id = `a-${crypto.randomUUID()}`;
    draft.doc.arrows.push(newTruthArrow(id));
    draft.doc.inventory_complete = false;
    draft.selected = id;
    clearTruthTool(draft, "nock");
  });
}

function selectTruthTool(tool) {
  const draft = truthDraft();
  if (state.busy || !selectedTruthArrow(draft)) return;
  draft.tool = tool;
  refreshTruthView();
}

function placeTruthPoint(point) {
  const draft = truthDraft();
  const arrow = selectedTruthArrow(draft);
  if (!arrow || !["nock", "shaft", "contact"].includes(draft.tool)) return;
  if (draft.tool === "shaft" && arrow.spans.reduce((n, s) => n + s.points.length, 0) >= 2048) {
    $("truth-status").textContent = "Достигнут предел точек оси для одной стрелы.";
    return;
  }
  editTruth((active, a) => {
    if (active.tool === "nock") {
      a.nock = point;
      active.tool = "shaft";
      active.point = "nock";
    } else if (active.tool === "contact") {
      a.contact = { state: "observed", point };
      active.tool = "edit";
      active.point = "contact";
    } else {
      if (active.segment === null || a.spans[active.segment]?.kind !== active.spanKind) {
        a.spans.push({ kind: active.spanKind, gap_before: a.spans.length ? active.gap : null, points: [] });
        active.segment = a.spans.length - 1;
        active.insertion = null;
        active.gap = null;
      }
      const selected = a.spans[active.segment];
      const position = active.insertion ?? selected.points.length;
      selected.points.splice(position, 0, point);
      if (active.insertion !== null) active.insertion++;
      active.point = `s:${active.segment}:${position}`;
    }
  }, true);
}

function truthBreak() {
  const draft = truthDraft();
  if (!selectedTruthArrow(draft)?.spans.length) return;
  draft.segment = null;
  draft.insertion = null;
  draft.gap = $("truth-gap").value || "occluded";
  draft.tool = "shaft";
  refreshTruthView();
}

function truthImagePoint(event, rect, size, clamp = false) {
  if (!rect.width || !rect.height) return null;
  const fractions = [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
  if (!clamp && fractions.some((fraction) => fraction < 0 || fraction > 1)) return null;
  return fractions.map((fraction, i) => Math.round(Math.max(0, Math.min(size[i] - 1, fraction * size[i] - .5)) * 100) / 100);
}

function truthPointerDown(event) {
  if (!state.truthFrame || state.busy || state.truthGesture || event.button !== 0 || event.isPrimary === false) return;
  const draft = truthDraft();
  const arrow = selectedTruthArrow(draft);
  const stage = $("photo-stage");
  const rect = original.getBoundingClientRect();
  const size = draft.doc.frame.original_size;
  const point = truthImagePoint(event, rect, size);
  if (!point) return;
  const tool = !arrow || state.view === "compare" ? "pan" : draft.tool;
  const gesture = { pointer: event.pointerId, tool, x: event.clientX, y: event.clientY,
    left: stage.scrollLeft, top: stage.scrollTop, moved: false };
  if (tool === "edit") {
    const nearest = truthPoints(arrow).map((mark) => ({ ...mark,
      distance: Math.hypot((mark.point[0] - point[0]) * rect.width / size[0], (mark.point[1] - point[1]) * rect.height / size[1]),
    })).sort((a, b) => a.distance - b.distance)[0];
    if (nearest?.distance < 16) {
      gesture.mark = nearest;
      gesture.arrow = arrow.id;
      draft.point = nearest.key;
      refreshTruthView();
    }
  }
  state.truthGesture = gesture;
  stage.focus?.({ preventScroll: true });
  original.setPointerCapture?.(event.pointerId);
  event.preventDefault?.();
}

function truthPointerMove(event) {
  const gesture = state.truthGesture;
  if (!gesture || event.pointerId !== gesture.pointer) return;
  const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
  gesture.moved = true;
  if (gesture.tool === "pan") {
    const stage = $("photo-stage");
    stage.scrollLeft = gesture.left - dx;
    stage.scrollTop = gesture.top - dy;
  } else if (gesture.mark) {
    gesture.preview = truthImagePoint(event, original.getBoundingClientRect(), truthDraft().doc.frame.original_size, true);
    updateViews();
  }
}

function truthPointerEnd(event, commit) {
  const gesture = state.truthGesture;
  if (!gesture || event.pointerId !== gesture.pointer) return;
  state.truthGesture = null;
  if (!commit || gesture.tool === "pan") {
    if (gesture.preview) updateViews();
    return;
  }
  const point = truthImagePoint(event, original.getBoundingClientRect(), truthDraft().doc.frame.original_size, Boolean(gesture.mark));
  if (!point) return;
  if (gesture.mark && gesture.moved && selectedTruthArrow()?.id === gesture.arrow) {
    editTruth((_, arrow) => setTruthPoint(arrow, gesture.mark.key, point));
  } else if (!gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 5) {
    placeTruthPoint(point);
  } else if (gesture.preview) updateViews();
}

function drawTruth() {
  const frame = state.truthFrame;
  if (!frame) return;
  const { photo, draft } = frame;
  const context = original.getContext("2d");
  if (original.width !== photo.naturalWidth) original.width = photo.naturalWidth;
  if (original.height !== photo.naturalHeight) original.height = photo.naturalHeight;
  if (original.style) {
    const usable = $("photo-stage").clientWidth || photo.naturalWidth;
    original.style.width = state.zoom ? Math.max(photo.naturalWidth, Math.min(photo.naturalWidth * 2, usable * 2)) + "px" : "";
  }
  context.drawImage(photo, 0, 0);
  const displayed = original.getBoundingClientRect();
  const scale = Math.max(.5, original.width / (displayed.width || original.width));
  const pixel = (p) => p.map((value) => value + .5);
  const line = (points, color, weight, dashed) => {
    polyline(context, points, "#111820", (weight + 2) * scale, dashed);
    polyline(context, points, color, weight * scale, dashed);
  };
  if (state.view === "compare" && state.compareReport) {
    const active = state.compareReport.arrows.find((a) => a.arrow_id === draft.selected)?.prediction_index;
    for (const p of state.compareReport.predictions) {
      const color = active === p.index ? "#ffe9a8" : "#ffce80";
      for (const segment of p.inferred_spans) line(segment.map(pixel), "#ce986b", 1.1, true);
      for (const segment of p.visible_spans) line(segment.map(pixel), color, active === p.index ? 3.2 : 2.2, true);
      const anchor = p.nock || p.visible_spans[0]?.[0] || p.axis_ends[0] || p.contact;
      if (anchor) mark(context, pixel(anchor), color, `T${p.index}`, 4 * scale, Boolean(p.nock));
      if (p.contact) mark(context, pixel(p.contact), color, `T${p.index} Вх`, 4 * scale);
    }
  }
  const sorted = draft.doc.arrows.map((arrow, i) => ({ arrow, number: i + 1 }));
  sorted.sort((a, b) => Number(a.arrow.id === draft.selected) - Number(b.arrow.id === draft.selected));
  for (const { arrow, number } of sorted) {
    const selected = arrow.id === draft.selected;
    const color = selected ? "#c9ef9c" : "#b9dfff";
    const gesture = state.truthGesture;
    const location = (key, p) => pixel(gesture?.arrow === arrow.id && gesture.mark.key === key && gesture.preview ? gesture.preview : p);
    arrow.spans.forEach((span, i) => {
      const points = span.points.map((point, j) => location(`s:${i}:${j}`, point));
      line(points, span.kind === "observed" ? color : "#f0b9fc", selected ? 2.8 : 1.8, span.kind !== "observed");
      points.forEach(([x, y], j) => {
        const active = selected && draft.point === `s:${i}:${j}`;
        const half = scale * (active ? 4 : 2.5);
        context.fillStyle = "#111820";
        context.fillRect(x - half - scale, y - half - scale, 2 * (half + scale), 2 * (half + scale));
        context.fillStyle = span.kind === "observed" ? color : "#f0b9fc";
        context.fillRect(x - half, y - half, 2 * half, 2 * half);
        if (j === 0 || active) {
          const label = `${number} Ось`;
          const labelX = x + 7 * scale, labelY = y - 5 * scale;
          context.font = `bold ${11 * scale}px system-ui`;
          context.lineWidth = 2 * scale;
          context.strokeStyle = "#141615";
          context.strokeText(label, labelX, labelY);
          context.fillText(label, labelX, labelY);
        }
      });
    });
    if (arrow.nock) mark(context, location("nock", arrow.nock), color, `${number} Хв`, (selected ? 6 : 4.5) * scale, true);
    if (arrow.contact.point) mark(context, location("contact", arrow.contact.point), color, `${number} Вх`, (selected ? 6 : 4.5) * scale);
  }
}

function predictionRecord(result) {
  if (result?.schema_version !== 1 || !algorithms.includes(result.algorithm) ||
      !["rejected", "not_ready", "no_supported_arrows"].includes(result.status) ||
      !Array.isArray(result.candidates) || result.candidates.length > 24) {
    throw new Error("Ожидается штатный результат CAM01–07 версии 1.");
  }
  const frame = frameIdentity(result.frame);
  const point = (p) => validPoint(p, frame.original_size) ? p : null;
  const spans = (parts) => {
    if (!Array.isArray(parts) || parts.length > 128) throw new Error("Некорректные участки оси результата.");
    return parts.filter((part) => Array.isArray(part) && part.length === 2 && part.every(point));
  };
  const candidates = result.candidates.map((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw new Error("Некорректный кандидат CAM.");
    const record = {};
    if (point(candidate.anchor_original_px)) record.anchor_original_px = candidate.anchor_original_px;
    if (point(candidate.entry?.original_px)) record.entry = { original_px: candidate.entry.original_px };
    if (Array.isArray(candidate.shaft_ends) && candidate.shaft_ends.length === 2 &&
        candidate.shaft_ends.every((end) => point(end?.original_px))) {
      record.shaft_ends = candidate.shaft_ends.map(({ original_px }) => ({ original_px }));
    }
    if (candidate.path_evidence) {
      record.path_evidence = { observed_original_px: spans(candidate.path_evidence.observed_original_px),
        gaps_original_px: spans(candidate.path_evidence.gaps_original_px) };
    } else if (Object.hasOwn(candidate, "fragments_original_px")) {
      record.fragments_original_px = spans(candidate.fragments_original_px);
    }
    if (isScore(candidate.predicted_score?.points)) record.predicted_score = { points: candidate.predicted_score.points };
    const bounds = candidate.predicted_score_range;
    if (bounds?.status === "bounded" && isScore(bounds.min) && isScore(bounds.max) && bounds.min <= bounds.max) {
      record.predicted_score_range = { status: "bounded", min: bounds.min, max: bounds.max };
    }
    return record;
  });
  return { frame, algorithm: result.algorithm, schema_version: 1, status: result.status, candidates };
}

function rememberPrediction(result) {
  try {
    const prediction = predictionRecord(result);
    const key = identityKey(prediction.frame);
    if (!state.truthPredictions.has(key)) state.truthPredictions.set(key, new Map());
    state.truthPredictions.get(key).set(prediction.algorithm, { prediction, overrides: [] });
  } catch {
    // Older review bundles can still open without source SHA-256.
  }
}

function predictionsHere() {
  return state.truthFrame ? state.truthPredictions.get(identityKey(state.truthFrame.frame)) : null;
}

function currentComparison() {
  return predictionsHere()?.get(state.compareAlgorithm);
}

function camName(algorithm) {
  return `CAM-${algorithm.slice(3)}`;
}

async function requestComparison(truth, entry) {
  const response = await fetch("/api/compare-truth", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ truth, prediction: entry.prediction, overrides: entry.overrides }),
  });
  const report = await response.json();
  if (!response.ok) throw new Error(report.errors?.join(" · ") || `Локальная ошибка ${response.status}`);
  return report;
}

function refreshComparison() {
  const revision = ++state.compareRevision;
  const draft = truthDraft();
  const entry = currentComparison();
  state.compareReport = null;
  $("compare-status").textContent = entry ? "Сопоставление стрел…" :
    "Для этого кадра пока нет результата выбранного CAM. Откройте JSON или запустите анализ.";
  refreshTruthView();
  if (!draft || !entry) return Promise.resolve();
  return state.compareQueue = state.compareQueue.then(async () => {
    if (state.compareRevision !== revision) return;
    try {
      const currentIds = new Set(draft.doc.arrows.map(({ id }) => id));
      const report = await requestComparison(draft.doc, { ...entry,
        overrides: entry.overrides.filter(({ arrow_id }) => currentIds.has(arrow_id)) });
      if (state.compareRevision !== revision) return;
      state.compareReport = report;
      $("compare-status").textContent = report.prediction_status === "rejected" ?
        "CAM отклонил кадр при калибровке. Сохранены пропуски сравнения." : "";
    } catch (error) {
      if (state.compareRevision !== revision) return;
      $("compare-status").textContent = error.message;
    }
    refreshTruthView();
  });
}

function predictionScoreText(prediction) {
  if (Number.isInteger(prediction?.exact_score)) return String(prediction.exact_score);
  if (prediction?.score_range) return prediction.score_range.join("–");
  return "неизвестны";
}

function renderComparisonControls() {
  const draft = truthDraft();
  const available = predictionsHere();
  const entry = currentComparison();
  const report = state.compareReport;
  chooseOptions("compare-algorithm", algorithms.map((id) => [id, `${camName(id)} · ${available?.has(id) ? "есть результат" : "нет результата"}`]),
    state.compareAlgorithm);
  const arrows = draft.doc.arrows.map((a, i) => [a.id, `Стрела ${i + 1}`]);
  const ids = entry?.prediction.candidates.map((_, i) => [String(i + 1), `T${i + 1}`]) || [];
  const oldArrow = $("compare-arrow").value;
  const oldCandidate = $("compare-candidate").value;
  chooseOptions("compare-arrow", arrows, arrows.some(([id]) => id === oldArrow) ? oldArrow : arrows[0]?.[0] ?? "");
  chooseOptions("compare-candidate", ids, ids.some(([id]) => id === oldCandidate) ? oldCandidate : ids[0]?.[0] ?? "");
  $("compare-analyze").disabled = state.busy || !state.truthFrame.source;
  $("compare-export").disabled = $("compare-save-prediction").disabled = state.busy || !report;
  $("compare-link").disabled = $("compare-unlink").disabled = state.busy || !report || !arrows.length || !ids.length;
  $("compare-import-button").disabled = state.busy;
  renderComparisonResults(report, draft);
}

function renderComparisonResults(report, draft) {
  $("compare-arrows").replaceChildren();
  $("compare-summary").textContent = "";
  if (!report) return;
  const { summary } = report;
  const counts = summary.association_counts;
  const available = (metric) => metric.known ? `${metric.evaluated}/${metric.known}` : "—";
  const check = ({ met, checked }) => checked ? `${met}/${checked}` : "—";
  $("compare-summary").textContent =
    `Эталон ${summary.truth_arrows} · CAM ${summary.predictions} · совпало ${counts.matched} · вручную ${counts.manual} · ` +
    `неоднозначно ${counts.ambiguous} · без связи ${counts.unresolved} · пропуски ${counts.missed} · ` +
    `ложные кандидаты ${summary.false_positives ?? "—"}. Проверено · хвосты ${available(summary.nock)} · ` +
    `оси ${available(summary.shaft)} · входы ${available(summary.contact)} · очки ${available(summary.score)}. ` +
    `В эталоне неизвестны · хвосты ${summary.unknown_nocks} · входы ${summary.unknown_contacts} · очки ${summary.unknown_scores}. ` +
    `Точные верны ${check(summary.exact_scores)} · диапазон CAM содержит точные очки ${check(summary.predicted_range_on_exact)} · ` +
    `пересечение диапазонов ${check(summary.truth_range_overlap)} · покрытие диапазона эталона ${check(summary.truth_range_covered)}.`;
  const status = { matched: "Совпадение по хвосту", manual: "Ручное соответствие", ambiguous: "Неоднозначно",
    unresolved: "Не удалось связать", missed: "Пропуск" };
  const number = (value, unit = " px") => Number.isFinite(value) ? `${value.toFixed(1)}${unit}` : "—";
  const percent = (value) => number(Number.isFinite(value) ? value * 100 : null, "%");
  const xy = (point) => point ? `(${point.map((v) => v.toFixed(1)).join(", ")})` : "—";
  function detail(parent, text) {
    const p = document.createElement("p");
    p.className = "subtle";
    p.textContent = text;
    parent.append(p);
  }
  report.arrows.forEach((row, i) => {
    const arrow = draft.doc.arrows.find((a) => a.id === row.arrow_id);
    const p = report.predictions.find(({ index }) => index === row.prediction_index);
    const card = document.createElement("article");
    card.className = `arrow-card truth-compare-card${draft.selected === row.arrow_id ? " selected" : ""}`;
    button(card, `Стрела ${i + 1}${p ? ` ↔ T${p.index}` : ""} · ${status[row.status]}`, () => {
      draft.selected = row.arrow_id;
      $("compare-arrow").value = row.arrow_id;
      if (p) $("compare-candidate").value = String(p.index);
      refreshTruthView();
    });
    if (row.status === "ambiguous") detail(card, "Варианты · " +
      row.association_options.map((j) => j === null ? "без пары" : `T${j}`).join(", "));
    detail(card, `Эталон · хвост ${xy(arrow.nock)} · вход ${arrow.contact.point ? xy(arrow.contact.point) :
      contactLabels[arrow.contact.state].toLowerCase()} · очки ${truthScoreText(arrow.score)}`);
    detail(card, `CAM · хвост ${xy(p?.nock)} · вход ${xy(p?.contact)} · очки ${predictionScoreText(p)}${p?.score_range && p.exact_score !== null ?
        ` · диапазон ${p.score_range.join("–")}` : ""}.`);
    detail(card, `Ошибка хвоста ${number(row.nock_error_px)} · входа ${number(row.contact_error_px)}` +
      (row.score.exact_correct === null ? "" : row.score.exact_correct ? " · очки совпали" : " · очки различаются"));
    if (row.shaft) {
      const shaft = row.shaft;
      detail(card, `Ось · покрытие ${percent(shaft.visible_coverage)} · отклонение ${number(shaft.centerline_mean_px)} · угол ${number(shaft.angle_mean_deg, "°")}`);
      if (!shaft.annotated_visible_px) detail(card, `Отдельные точки оси · покрытие ${percent(shaft.marked_point_coverage)} · отклонение ${number(shaft.marked_point_error_mean_px)}`);
      detail(card, `Передняя видимая точка ${number(shaft.front_visible_error_px)} · конец до входа ${number(shaft.front_endpoint_error_px)} · ` +
        `за входом ${number(shaft.beyond_contact_px)} · вне оси на проверенных участках ${percent(shaft.extension_off_axis_fraction)} · ` +
        `без видимого эталона ${number(shaft.extension_unassessed_px)}`);
    }
    if (p?.shaft_basis === "axis_estimate") detail(card, "CAM сообщил общую ось. Видимость её участков не подтверждена.");
    $("compare-arrows").append(card);
  });
  if (report.unassigned_predictions.length) detail($("compare-arrows"), report.unassigned_predictions.map(({ index, status }) =>
    `T${index} · ${{ ambiguous: "неоднозначно", false_positive: "ложный кандидат", unassigned: "без связи" }[status]}`).join(" / "));
}

async function openPickedFrame() {
  const source = pickedMedia();
  const preview = await request(source.file, { suffix: source.suffix, timestamp: source.timestamp }, false, true);
  await openTruthFrame(preview, source);
}

for (const mode of ["review", "truth", "compare"]) $(`mode-${mode}`).addEventListener("click", () => selectLabView(mode));
$("open-frame").addEventListener("click", () => task(openPickedFrame));
$("truth-add").addEventListener("click", newArrow);
$("truth-undo").addEventListener("click", undoTruth);
$("truth-arrow").addEventListener("change", () => {
  const draft = truthDraft();
  draft.selected = $("truth-arrow").value;
  clearTruthTool(draft);
  refreshTruthView();
});
for (const [id, step] of [["truth-earlier", -1], ["truth-later", 1]]) $(id).addEventListener("click", () => {
  editTruth((draft, arrow) => {
    const list = draft.doc.arrows;
    const index = list.indexOf(arrow);
    const other = index + step;
    if (other >= 0 && other < list.length) [list[index], list[other]] = [list[other], list[index]];
  });
});
for (const tool of Object.keys(truthInstructions)) $(`truth-${tool}`).addEventListener("click", () => selectTruthTool(tool));
$("truth-span-kind").addEventListener("change", () => {
  const draft = truthDraft();
  draft.spanKind = $("truth-span-kind").value;
  draft.segment = null;
  draft.insertion = null;
  refreshTruthView();
});
$("truth-break").addEventListener("click", truthBreak);
$("truth-contact-state").addEventListener("change", () => {
  const value = $("truth-contact-state").value;
  if (value === "observed") selectTruthTool("contact");
  else editTruth((draft, arrow) => {
    arrow.contact = { state: value, point: null };
    if (draft.tool === "contact") draft.tool = "edit";
  });
});
$("truth-point").addEventListener("change", () => {
  truthDraft().point = $("truth-point").value;
  refreshTruthView();
});
$("truth-move").addEventListener("click", () => {
  const draft = truthDraft();
  const point = ["truth-x", "truth-y"].map((id) => $(id).value === "" ? NaN : Number($(id).value));
  if (!validPoint(point, draft.doc.frame.original_size)) {
    $("truth-status").textContent = "Координата должна быть внутри исходного кадра.";
    return;
  }
  editTruth((active, arrow) => setTruthPoint(arrow, active.point, point));
});
$("truth-remove-point").addEventListener("click", () => editTruth((draft, arrow) => {
  setTruthPoint(arrow, draft.point, null);
  draft.segment = null;
  draft.insertion = null;
  draft.point = "";
}));
$("truth-resume-span").addEventListener("click", () => {
  const draft = truthDraft();
  const [, segment, point] = draft.point.split(":").map(Number);
  const span = selectedTruthArrow(draft).spans[segment];
  if (!span) return;
  Object.assign(draft, { segment, insertion: point + 1, spanKind: span.kind, gap: null, tool: "shaft" });
  refreshTruthView();
});
for (const [id, key] of [["truth-visibility", "visibility"], ["truth-physical", "physical_arrow_id"]]) {
  $(id).addEventListener("change", () => {
    const value = $(id).value.trim();
    const draft = truthDraft();
    if (key === "physical_arrow_id" && value && draft.doc.arrows.some((a) => a.id !== draft.selected && a[key].trim() === value)) {
      $("truth-status").textContent = "Такой ID физической стрелы уже есть в этом кадре.";
      return;
    }
    editTruth((_, arrow) => { arrow[key] = value; });
  });
}
for (const key of ["state", "value", "min", "max", "reason"]) $(`truth-score-${key}`).addEventListener(key === "state" ? "change" : "input", () => {
  const draft = truthDraft(), arrow = selectedTruthArrow(draft);
  const previous = draft.scoreEdits.get(arrow.id) || arrow.score;
  const value = $(`truth-score-${key}`).value;
  const edit = { ...previous, [key]: value };
  if (key === "state" && previous.state !== value) edit.reason = "";
  draft.scoreEdits.set(arrow.id, edit);
  syncTruthUnload();
  if (key === "state") renderTruthScore(draft, arrow);
});
$("truth-save-score").addEventListener("click", () => {
  const draft = truthDraft(), arrow = selectedTruthArrow(draft);
  const current = draft.scoreEdits.get(arrow.id);
  if (!current) return;
  const integer = (value) => value === "" || value === null ? null : Number(value);
  const score = { state: current.state, reason: current.reason.trim(),
    value: current.state === "exact" ? integer(current.value) : null,
    min: current.state === "range" ? integer(current.min) : null,
    max: current.state === "range" ? integer(current.max) : null };
  if (!score.reason || score.state === "exact" && !isScore(score.value) ||
      score.state === "range" && (!isScore(score.min) || !isScore(score.max) || score.min >= score.max)) {
    $("truth-status").textContent = "Укажите очки от 0 до 10 и источник, основание диапазона или причину неизвестности.";
    return;
  }
  editTruth((active, a) => {
    a.score = score;
    active.scoreEdits.delete(a.id);
  });
});
for (const [id, remove] of [["truth-clear", false], ["truth-delete", true]]) $(id).addEventListener("click", () => {
  if (!globalThis.confirm(remove ? "Удалить выбранную стрелу из эталона?" : "Очистить выбранную стрелу?")) return;
  editTruth((draft, arrow) => {
    const index = draft.doc.arrows.indexOf(arrow);
    draft.scoreEdits.delete(arrow.id);
    if (remove) {
      draft.doc.arrows.splice(index, 1);
      draft.selected = draft.doc.arrows[Math.min(index, draft.doc.arrows.length - 1)]?.id ?? null;
      draft.doc.inventory_complete = false;
    } else {
      // Clearing observations keeps the manual identifiers used to link other views.
      draft.doc.arrows[index] = { ...newTruthArrow(arrow.id), physical_arrow_id: arrow.physical_arrow_id };
    }
    clearTruthTool(draft, remove ? "edit" : "nock");
  });
});
$("truth-complete").addEventListener("change", () => editTruth((draft) => {
  draft.doc.inventory_complete = $("truth-complete").checked;
}));
for (const [id, key] of Object.entries(truthMetaFields)) $(id).addEventListener("change", () => {
  const raw = $(id).value.trim();
  const value = key === "shaft_diameter_mm" ? raw ? Number(raw) : null : key === "split" ? raw || null : raw;
  if (key === "shaft_diameter_mm" && value !== null && (!Number.isFinite(value) || value < 1 || value > 20)) {
    $("truth-status").textContent = "Диаметр должен быть от 1 до 20 мм.";
    return;
  }
  editTruth((draft) => { draft.doc.metadata[key] = value; });
});
$("truth-export").addEventListener("click", () => {
  const draft = truthDraft();
  try {
    if (draft.scoreEdits.size) throw new Error("Примените введённые очки. Проверьте поля у стрел с незавершённым вводом.");
    const doc = validateTruth(draft.doc, state.truthFrame.frame);
    saveJson(doc, "vision-lab-truth.json");
    draft.saved = JSON.stringify(doc);
    syncTruthUnload();
    refreshTruthView();
    $("truth-status").textContent = "Эталон передан на сохранение. Проверьте файл в загрузках браузера.";
  } catch (error) {
    $("truth-status").textContent = error.message;
  }
});
$("truth-import-button").addEventListener("click", () => $("truth-import").click());
$("truth-import").addEventListener("change", async () => {
  const input = $("truth-import"), file = input.files[0], open = state.truthFrame;
  if (!file || !open) return;
  try {
    if (file.size > truthMimeLimit) throw new Error("Эталон превышает 2 МиБ.");
    const doc = validateTruth(JSON.parse(await file.text()), open.frame);
    if (open !== state.truthFrame) return;
    const draft = open.draft;
    if (truthDirty(draft) && !globalThis.confirm("Заменить несохранённый эталон этого кадра?")) return;
    Object.assign(draft, { doc, saved: JSON.stringify(doc), history: [], selected: doc.arrows[0]?.id ?? null });
    draft.scoreEdits.clear();
    clearTruthTool(draft);
    syncTruthUnload();
    refreshTruthView();
    if (state.view === "compare") refreshComparison();
    $("truth-status").textContent = "Эталон открыт. SHA-256, размер и кадр совпали.";
  } catch (error) {
    $("truth-status").textContent = error.message;
  } finally {
    input.value = "";
  }
});

function truthShortcut(event) {
  if (state.busy || state.truthGesture || !truthDraft() || event.target !== $("photo-stage") || event.repeat) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (key === "z" || event.code === "KeyZ")) undoTruth();
  else if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  else if (key === "n" || event.code === "KeyN") newArrow();
  else if (key === "b" || event.code === "KeyB") truthBreak();
  else if (key === "1") selectTruthTool("nock");
  else if (key === "2") selectTruthTool("shaft");
  else if (key === "3") selectTruthTool("contact");
  else if (key === "escape") selectTruthTool("edit");
  else return;
  event.preventDefault();
}

$("compare-algorithm").addEventListener("change", () => {
  state.compareAlgorithm = $("compare-algorithm").value;
  refreshComparison();
});
$("compare-analyze").addEventListener("click", () => task(async () => {
  const { source, frame } = state.truthFrame;
  const { file, suffix, timestamp } = source;
  await state.compareQueue;
  const result = await request(file, { ...options(), algorithm: state.compareAlgorithm, suffix, timestamp }, false);
  assertSameFrame(frame, frameIdentity(result.frame));
  rememberPrediction(result);
  await refreshComparison();
}));
$("compare-import-button").addEventListener("click", () => $("compare-import").click());
$("compare-import").addEventListener("change", () => task(async () => {
  const input = $("compare-import"), file = input.files[0];
  if (!file) return;
  try {
    if (file.size > 24 * 1024 ** 2) throw new Error("Результат превышает 24 МиБ.");
    const data = JSON.parse(await file.text());
    const result = data.result || data;
    const prediction = predictionRecord(result);
    assertSameFrame(state.truthFrame.frame, prediction.frame);
    // Validate before replacing the active comparison.
    await state.compareQueue;
    await requestComparison(truthDraft().doc, { prediction, overrides: [] });
    rememberPrediction(result);
    state.compareAlgorithm = prediction.algorithm;
    await refreshComparison();
  } finally {
    input.value = "";
  }
}));
for (const [id, link] of [["compare-link", true], ["compare-unlink", false]]) $(id).addEventListener("click", () => {
  const entry = currentComparison();
  if (!entry || !state.compareReport) return;
  const arrow_id = $("compare-arrow").value;
  const prediction_index = Number($("compare-candidate").value);
  const overrides = entry.overrides.filter((override) => override.arrow_id !== arrow_id);
  if (link) {
    const owner = overrides.find((override) => override.prediction_index === prediction_index);
    if (owner) {
      $("compare-status").textContent = "Кандидат уже связан вручную. Сначала снимите прежнюю связь.";
      return;
    }
    overrides.push({ arrow_id, prediction_index });
  }
  entry.overrides = overrides;
  refreshComparison();
});
$("compare-save-prediction").addEventListener("click", () => {
  const entry = currentComparison();
  if (entry && state.compareReport) saveJson(entry.prediction, `vision-lab-${entry.prediction.algorithm}.json`);
});
$("compare-export").addEventListener("click", () => {
  if (state.compareReport) saveJson(state.compareReport, "vision-lab-comparison.json");
});
