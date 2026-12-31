/*
    Copyright (C) Paul Falstad and Iain Sharp

    This file is part of CircuitJS1.

    CircuitJS1 is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.

    CircuitJS1 is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with CircuitJS1.  If not, see <http://www.gnu.org/licenses/>.
*/


import { CirSim } from "./CirSim";
import { CircuitElm } from "./CircuitElm";
import { Color } from "./Color";
import { Graphics } from "./Graphics";
import { Point } from "./Point";

export const ICON_WIDTH = 40;
export const ICON_HEIGHT = 26;
// pixels per icon pixel, so icons stay sharp on high resolution screens
const OVERSAMPLE = 3;
// don't enlarge a part more than this, so small ones (a ground) don't look bigger than others
const MAX_SCALE = .62;
// text that would be smaller than this (in icon pixels) is left out, as it's only noise
const MIN_TEXT = 4.5;
const MIN_LINE = 1.1;

// draws an element at icon size: lines don't get too thin, and unreadable text is left out
class IconGraphics extends Graphics {
    constructor(context: CanvasRenderingContext2D, private iconScale: number) { super(context); }

    setLineWidth(width: number): void {
        super.setLineWidth(Math.max(width, MIN_LINE / this.iconScale));
    }

    drawString(s: string, x: number, y: number): void {
        if (this.currentFontSize * this.iconScale >= MIN_TEXT)
            super.drawString(s, x, y);
    }
}

// Makes the icons of the parts panel, by drawing the elements themselves.  So every part has
// one, it's the symbol the part has in the circuit, and new parts need no artwork.  An icon is
// a PNG to be used as a CSS mask: only its shape counts, the color comes from the style sheet.
export class PartIcons {
    private static cache = new Map<string, Promise<string | null>>();

    // forget the icons of the classes starting with prefix.  (The symbols depend on some options,
    // like European resistors, and a subcircuit's on its model.)
    static clear(prefix = ""): void {
        for (const cls of [...PartIcons.cache.keys()])
            if (cls.startsWith(prefix))
                PartIcons.cache.delete(cls);
    }

    // the icon of the element constructElement(cls) makes, as a data URL (null if it can't be drawn)
    static get(cls: string): Promise<string | null> {
        let icon = PartIcons.cache.get(cls);
        if (icon == null) {
            icon = CirSim.loadClass(cls).then(() => PartIcons.draw(cls)).catch((e): null => {
                CirSim.console("can't draw icon for " + cls + ": " + e);
                return null;
            });
            PartIcons.cache.set(cls, icon);
        }
        return icon;
    }

    private static draw(cls: string): string | null {
        // (making a unijunction transistor turns this on, for the circuit it's meant to go in)
        const { adjustTimeStep } = CirSim.theApp.sim;
        const elm: CircuitElm | null = CirSim.constructElement(cls, 0, 0);
        CirSim.theApp.sim.adjustTimeStep = adjustTimeStep;
        if (elm == null)
            return null;
        try {
            // give this a bend, or it'd look like a plain wire
            if (elm.isRoutedWireElm())
                (elm as any).setPoints([new Point(0, 32), new Point(32, 32), new Point(32, 0), new Point(64, 0)]);
            else
                elm.dragPlace(0, 0, false);
            return PartIcons.drawElement(elm);
        } finally {
            elm.delete();
        }
    }

    private static drawElement(elm: CircuitElm): string | null {
        // draw it once in actual size to see how much room it needs (the bounding box is only
        // good enough for selecting an element)
        const bb = elm.getBoundingBox();
        const margin = 40;
        const x0 = Math.min(bb.x, elm.x, elm.x2) - margin, y0 = Math.min(bb.y, elm.y, elm.y2) - margin;
        const w = Math.ceil(Math.max(bb.x + bb.width, elm.x, elm.x2) + margin - x0);
        const h = Math.ceil(Math.max(bb.y + bb.height, elm.y, elm.y2) + margin - y0);
        const trial = PartIcons.makeCanvas(w, h);
        trial.translate(-x0, -y0);
        PartIcons.drawPlain(elm, new IconGraphics(trial, MAX_SCALE));
        const used = PartIcons.usedArea(trial.getImageData(0, 0, w, h));
        if (used == null)
            return null;

        const scale = Math.min((ICON_WIDTH - 2) / used.width, (ICON_HEIGHT - 2) / used.height, MAX_SCALE);
        const context = PartIcons.makeCanvas(ICON_WIDTH * OVERSAMPLE, ICON_HEIGHT * OVERSAMPLE);
        context.scale(OVERSAMPLE, OVERSAMPLE);
        context.translate(ICON_WIDTH / 2, ICON_HEIGHT / 2);
        context.scale(scale, scale);
        context.translate(-(x0 + used.x + used.width / 2), -(y0 + used.y + used.height / 2));
        PartIcons.drawPlain(elm, new IconGraphics(context, scale));
        const { width, height } = context.canvas;
        const image = context.getImageData(0, 0, width, height);
        PartIcons.makeMask(image.data);
        context.putImageData(image, 0, 0);
        return context.canvas.toDataURL();
    }

    // Elements are drawn for a black background, and some have black areas.  So make dark pixels
    // transparent, and all others, whatever their color, as solid as they were.
    static makeMask(data: Uint8ClampedArray): void {
        for (let i = 0; i < data.length; i += 4) {
            const brightness = Math.max(data[i], data[i + 1], data[i + 2]);
            data[i + 3] = data[i + 3] * Math.min(1, brightness / 128);
        }
    }

    private static makeCanvas(width: number, height: number): CanvasRenderingContext2D {
        const cv = document.createElement("canvas");
        cv.width = width;
        cv.height = height;
        return cv.getContext("2d", { willReadFrequently: true })!;
    }

    // draw an element without its value, voltage colors, or current
    private static drawPlain(elm: CircuitElm, g: Graphics): void {
        const menus = CirSim.theApp.menus;
        const off = [menus.voltsCheckItem, menus.powerCheckItem, menus.showValuesCheckItem, menus.dotsCheckItem,
                     menus.printableCheckItem];
        const { whiteColor, lightGrayColor } = CircuitElm;
        const states = off.map(item => item.getState());
        off.forEach(item => item.setState(false));
        try {
            CircuitElm.whiteColor = Color.white;
            CircuitElm.lightGrayColor = Color.lightGray;
            g.context.lineCap = "round";
            g.setLineWidth(1);
            g.setFont(CircuitElm.unitsFont);
            elm.draw(g);
        } finally {
            off.forEach((item, i) => item.setState(states[i]));
            CircuitElm.whiteColor = whiteColor;
            CircuitElm.lightGrayColor = lightGrayColor;
        }
    }

    // the part of an image that has anything in it
    static usedArea(image: { width: number, height: number, data: ArrayLike<number> }):
            { x: number, y: number, width: number, height: number } | null {
        let x1 = image.width, y1 = image.height, x2 = -1, y2 = -1;
        for (let y = 0; y < image.height; y++) {
            for (let x = 0; x < image.width; x++) {
                if (image.data[(y * image.width + x) * 4 + 3] < 40)
                    continue;
                x1 = Math.min(x1, x);
                x2 = Math.max(x2, x);
                y1 = Math.min(y1, y);
                y2 = y;
            }
        }
        return x2 < 0 ? null : { x: x1, y: y1, width: x2 - x1 + 1, height: y2 - y1 + 1 };
    }
}
