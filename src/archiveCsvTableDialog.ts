// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { CsvTableOptions, CsvTableSetup, csvTableRowCount } from "./shared/mur/archiveCsv";

export function showCsvTableDialog(
  dialog: HTMLDialogElement,
  setup: CsvTableSetup,
  port: MessagePort,
  cancel: () => void
) {
  const form = dialog.querySelector("form")!;
  const fixed = form.elements.namedItem("fixed") as HTMLInputElement;
  const interval = form.elements.namedItem("interval") as HTMLInputElement;
  const search = form.elements.namedItem("search") as HTMLInputElement;
  const list = dialog.querySelector(".csv-signals")!;
  const status = dialog.querySelector(".csv-status")!;
  const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const cancelButton = dialog.querySelector<HTMLButtonElement>(".csv-cancel")!;
  form.reset();
  const rows = setup.signals.map(({ key, unit }) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "mv-checkbox";
    checkbox.value = key;
    const name = unit ? `${key} (${unit})` : key;
    label.append(checkbox, name);
    return { label, checkbox, query: name.toLowerCase() };
  });
  list.replaceChildren(...rows.map(({ label }) => label));
  list.scrollTop = 0;

  function update() {
    const query = search.value.trim().toLowerCase();
    for (const row of rows) row.label.hidden = !row.query.includes(query);
    const keys = rows.filter(({ checkbox }) => checkbox.checked).map(({ checkbox }) => checkbox.value);
    interval.disabled = !fixed.checked;
    const intervalMs = fixed.checked ? interval.valueAsNumber : null;
    submit.title = fixed.checked
      ? "One column per selected signal and one row per sampling interval."
      : "One column per selected signal and one row per recorded sample time.";
    submit.disabled = true;
    if (intervalMs !== null && (!interval.validity.valid || !Number.isSafeInteger(intervalMs))) {
      status.textContent = "Enter a whole interval of at least 1 ms.";
    } else if (keys.length === 0) {
      status.textContent = rows.every(({ label }) => label.hidden)
        ? "No matching signals. Try a different filter."
        : "Select signals to include in the CSV.";
    } else if (intervalMs === null) {
      status.textContent = `${keys.length.toLocaleString()} selected`;
      submit.disabled = false;
    } else {
      try {
        const count = csvTableRowCount(setup.range, intervalMs, keys.length);
        status.textContent = `${keys.length.toLocaleString()} selected · ${count.toLocaleString()} rows`;
        submit.disabled = false;
      } catch {
        // The row count exceeds the CSV Table limit. Keep the controls available so the user can reduce it.
        status.textContent = "Select fewer signals or increase the interval to reduce the table size.";
      }
    }
    return { keys, intervalMs } satisfies CsvTableOptions;
  }

  const cancelExport = () => {
    dialog.close();
    cancel();
  };
  form.oninput = update;
  form.onsubmit = (event) => {
    event.preventDefault();
    const options = update();
    if (submit.disabled) return;
    port.postMessage(options);
    dialog.close();
  };
  cancelButton.onclick = cancelExport;
  dialog.oncancel = (event) => {
    event.preventDefault();
    cancelExport();
  };
  dialog.onclose = () => {
    port.close();
    list.replaceChildren();
    form.oninput = form.onsubmit = cancelButton.onclick = dialog.oncancel = dialog.onclose = null;
  };
  update();
  dialog.showModal();
}
