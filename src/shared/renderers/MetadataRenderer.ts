// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.
import { MERGE_PREFIX } from "../log/LogKeyUtils";
import TabRenderer from "./TabRenderer";

export default class MetadataRenderer implements TabRenderer {
  private NO_DATA_ALERT: HTMLElement;
  private TABLE_CONTAINER: HTMLElement;
  private TABLE_BODY: HTMLElement;

  private lastDataString: string = "";

  constructor(root: HTMLElement) {
    this.NO_DATA_ALERT = root.getElementsByClassName("tab-centered")[0] as HTMLElement;
    this.TABLE_CONTAINER = root.getElementsByClassName("metadata-table-container")[0] as HTMLElement;
    this.TABLE_BODY = root.getElementsByClassName("metadata-table")[0].firstElementChild as HTMLElement;
  }

  getAspectRatio(): number | null {
    return null;
  }

  render(command: MetadataRendererCommand): void {
    // Exit if nothing has changed
    let dataString = JSON.stringify(command);
    if (dataString === this.lastDataString) {
      return;
    }
    this.lastDataString = dataString;

    // Remove old rows and headers
    while (this.TABLE_BODY.childElementCount > 1) {
      this.TABLE_BODY.removeChild(this.TABLE_BODY.lastChild as HTMLElement);
    }
    while (this.TABLE_BODY.firstElementChild!.childElementCount > 1) {
      this.TABLE_BODY.firstElementChild!.removeChild(this.TABLE_BODY.firstElementChild!.lastChild as HTMLElement);
    }

    // Update header
    if (Object.values(command).some((value) => value !== null)) {
      this.TABLE_BODY.firstElementChild!.appendChild(document.createElement("th")).innerText = "Value";
    }
    const columns = this.TABLE_BODY.firstElementChild!.childElementCount;

    // Add rows
    let keys = Object.keys(command);
    keys.sort();
    keys.sort((a, b) => {
      if (a.startsWith("/" + MERGE_PREFIX)) a = a.slice(a.indexOf("/", MERGE_PREFIX.length + 1));
      if (b.startsWith("/" + MERGE_PREFIX)) b = b.slice(b.indexOf("/", MERGE_PREFIX.length + 1));
      return a.localeCompare(b);
    });
    keys.forEach((key) => {
      let row = document.createElement("tr");
      this.TABLE_BODY.appendChild(row);
      for (let i = 0; i < columns; i++) {
        let cell = document.createElement("td");
        row.appendChild(cell);

        if (i === 0) {
          cell.innerText = key.substring(1);
        } else {
          let value = command[key];
          if (value !== null) {
            cell.innerText = value;
          } else {
            cell.innerText = "NA";
            cell.classList.add("no-data");
          }
        }
      }
    });

    // Show/hide table
    let showTable = keys.length > 0;
    this.NO_DATA_ALERT.hidden = showTable;
    this.TABLE_CONTAINER.hidden = !showTable;
  }

  saveState(): unknown {
    return null;
  }

  restoreState(state: unknown): void {}
}

export type MetadataRendererCommand = {
  [id: string]: string | null;
};
