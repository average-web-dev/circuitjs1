/*
    Copyright (C) Paul Falstad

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

import { EditDialog } from "./EditDialog";
import { CirSim } from "./CirSim";
import { ScriptModel } from "./ScriptModel";
import type { ScriptChipElm } from "./ScriptChipElm";

export class EditScriptModelDialog extends EditDialog {
    // the chip to give a new model to
    constructor(private readonly model: ScriptModel, app: CirSim, private chip: ScriptChipElm | null) {
        super(model, app);
    }

    apply(): boolean {
        const ok = super.apply();
        if (!ok)
            return false;
        if (!this.model.name)
            this.model.pickName();
        // (once it has the new model, any more changes are changes to that)
        this.chip?.setModel(this.model);
        this.chip = null;
        return true;
    }

    closeDialog(): void {
        super.closeDialog();
        CirSim.editDialog?.resetDialog();
    }
}
