// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import { hex } from "color-convert";
import { BaseWindow, BrowserWindow, Menu, MenuItemConstructorOptions, nativeImage, nativeTheme } from "electron";
import { ensureThemeContrast } from "../../shared/Colors";
import { MenuAnchor, MenuEntry } from "../common/menus";

/** A square of the colour, as a menu icon. */
function colorIcon(value: string): Electron.NativeImage {
  const size = 15;
  const color = hex.rgb(ensureThemeContrast(value, nativeTheme.shouldUseDarkColors));
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    // Bitmaps are in BGR format, so reverse the directions
    buf[i * 4 + 0] = color[2];
    buf[i * 4 + 1] = color[1];
    buf[i * 4 + 2] = color[0];
    buf[i * 4 + 3] = 255;
  }
  return nativeImage.createFromBitmap(buf, { height: size, width: size });
}

/**
 * Native menu items for a shared menu. `beforeClick` gets the window a click came from; the application menu uses
 * it to pick the window to act on.
 */
export function electronMenuTemplate(
  items: MenuEntry[],
  beforeClick?: (window: BaseWindow | undefined) => void
): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if (item === "separator") return { type: "separator" };
    return {
      // A single "&" marks a mnemonic in native menus
      label: item.label.replaceAll("&", "&&"),
      type: item.submenu ? "submenu" : item.checked !== undefined ? "checkbox" : "normal",
      checked: item.checked,
      enabled: item.enabled,
      visible: item.visible,
      icon: item.color ? colorIcon(item.color) : undefined,
      accelerator: item.accelerator,
      click: item.click
        ? (_menuItem, window) => {
            beforeClick?.(window);
            item.click!();
          }
        : undefined,
      submenu: item.submenu ? electronMenuTemplate(item.submenu, beforeClick) : undefined
    };
  });
}

/** Opens a shared menu as a native popup menu on a window. */
export function popupElectronMenu(window: BrowserWindow, items: MenuEntry[], anchor: MenuAnchor) {
  const menu = Menu.buildFromTemplate(electronMenuTemplate(items));
  const { rect, place } = anchor;
  if (place === "pointer") menu.popup({ window });
  else if (place === "below") menu.popup({ window, x: Math.round(rect.x), y: Math.ceil(rect.y + rect.height) });
  else menu.popup({ window, x: Math.round(rect.x + rect.width), y: Math.round(rect.y) });
}
