# Component libraries

A component library is a file of models (diodes, transistors, MOSFETs, relays, subcircuits, ...)
that you add once with **Tools > Component Libraries...** and can then use in every circuit.
It's saved in the browser (IndexedDB), so it also works offline.

*Add Starter Library* adds the one that comes with the app, with common parts (see below). You
can add others by

* choosing a **file** with *Add From File...*. There's nothing to update it from: choose the new
  version, and it replaces the library with the same `name`.
* its **URL** (`https://...`). The server has to allow other sites to load it (CORS). *Update*
  loads the file again.
* the URL of a **manifest**, a small file that says where the library is and which version it
  has (see below). Then *Update* only loads the library if there's a new version.
* a **data: URL** holding the file itself, as base64 (`data:text/xml;base64,...`) or as
  percent-encoded text (`data:text/xml,...`). There's nothing to update it from: add the new
  version, and it replaces the library with the same `name`.

To make a data: URL from a file:

```bash
echo "data:text/xml;base64,$(base64 -w0 library.xml)"
```

## Manifest

A manifest is a JSON file:

```json
{
  "type": "circuitjs-library",
  "name": "Example parts",
  "version": "1.0",
  "library": "example-parts-1.0.xml"
}
```

`library` is the address of the library file, relative to the manifest's own. `name` is optional.
`version` can be any text. *Update* loads the manifest, and the library only if `version` or
`library` is different from last time, so change one of them whenever the library changes. The
manifest's name and version are used in place of those in the library file.

Updates are only looked for when you press *Update*, never by themselves.

## Format

The file has the same format as the ones that **Tools > Subcircuit/Model Manager... > Export**
saves. So the easiest way to make a library is to make the models in the simulator, export them,
and add a `name` and `version`.

```xml
<cir lib="1" name="Example parts" version="1.0">
  <dm nm="EX-DIODE" f="0" is="4.35e-9" rs="0.65" n="1.9" bv="75"/>
  <tm nm="EX-NPN" f="0" is="1e-14" vaf="0.0135" br="1" cje="4.5e-12" cjc="3.6e-12" tf="3e-10"/>
  <mm nm="EX-NMOS" f="0" vt="2.1" be="0.3" la="0.01" cgs="5e-11" cgd="5e-12" sb="1" bd="1"/>
  <ccm nm="EX-CLAMP" f="0" sx="2" sy="2">
    <ext nm="in" nd="1" ps="0" sd="2"/>
    <ext nm="out" nd="2" ps="0" sd="3"/>
    <r nn="1 2" r="1000"/>
    <d nn="0 2" mo="EX-DIODE"/>
  </ccm>
</cir>
```

The file has to start with `<cir ... lib="1" ...>` (an `<?xml ...?>` line before it is fine).
`name` and `version` are optional text; without a name, the file name is used.

Each element in it is a model. `nm` is its name, which is what the part's model list shows.
Values are plain numbers in SI units: `4.5e-12`, not `4.5p`.

| Element | Model | Attributes |
|---|---|---|
| `dm` | diode, Zener, LED | `ty` type it's for: `silicon`, `schottky`, `led` or `zener` (all without it), `is` saturation current, `rs` series resistance, `n` emission coefficient, `bv` breakdown voltage (0 = none), `fi` forward current rating |
| `tm` | bipolar transistor | `ty` type it's for: `npn` or `pnp` (both without it), `is` saturation current (required), `nf` `nr` emission coefficients, `bf` `br` forward and reverse beta, `vaf` `var` **1 /** Early voltage, `ikf` `ikr` **1 /** roll-off current, `ise` `ne` `isc` `nc` leakage, `cje` `vje` `mje` `cjc` `vjc` `mjc` junction capacitances, `tf` `tr` transit times |
| `mm` | MOSFET, or JFET with `f="1"` | `ch` channel it's for: `n` or `p` (both without it), `vt` threshold voltage, `be` beta (A/V²), `la` lambda (1/V), `cgs` `cgd` `cds` capacitances, `rd` `rg` series resistances in the drain and gate, `dis` `dn` `dbv` saturation current, emission coefficient and breakdown voltage of the body diode, `sb` show bulk, `bd` body diode, `bt` body terminal, `dsy` digital symbol, `sbd` show body diode |
| `rlm` | relay | `in` inductance, `coR` coil resistance, `on` `of` on and off current, `ron` `rof` contact resistances, `sw` switching time, `po` poles, `cs` coil style |
| `clm` | custom logic | `in` `o` inputs and outputs (comma separated), `if` info text; the rules are the element's text |
| `plm` | pin layout of a chip | made with the pin layout editor |
| `ccm` | subcircuit | see below |

`f` holds flags, normally `0`. Whether a transistor is NPN or PNP, or a MOSFET N or P channel, is
set by the part in the circuit. A model can say which it's for, and is then only offered for
those: `ty` for transistors, `ch` for MOSFETs and JFETs. Without it, it's offered for both. The
values are the same for both, without minus signs.

A diode's `ty` works the same way. LEDs are offered `led` models, Zener diodes `zener`, and
ordinary diodes both `silicon` and `schottky`, as there's no separate Schottky diode. Models
without it are offered for all of them, but for Zener diodes only if they have a `bv`.

Each transistor also has its own gain (hFE). It's set to the model's `bf` when you choose the
model for it, if there is one.

A subcircuit (`ccm`) is `sx` by `sy` units in size. Each `ext` is a pin: its name `nm`, the node
`nd` it's connected to, its side `sd` (0 top, 1 bottom, 2 left, 3 right) and its position `ps`
along that side. The other elements are the parts inside, written as in a circuit file, but with
`nn`, the nodes their terminals are connected to, in place of a position. Node 0 is ground.
`mo` names the model of a part. It's much easier to draw a subcircuit and export it than to
write one by hand.

## SPICE files

A library can also be a SPICE file (often `.lib` or `.mod`) with `.model` lines, by URL, data: URL
or manifest. These can be read:

| SPICE | Notes |
|---|---|
| `D` | not capacitance and recovery time (`CJO`, `TT`) |
| `NPN`, `PNP` | not the resistances (`RB`, `RC`, `RE`) |
| `NMOS`, `PMOS` | only `LEVEL=1` |
| `VDMOS` | its capacitances change with the voltage, but ours are constant. The averages for switching half the rated voltage (`Vds`, or else `BV`) are used |
| `NJF`, `PJF` | not the resistances |

`.subckt` definitions can't be read, and models inside them are left out. Many manufacturers'
power MOSFETs are like that. The dialog shows what was left out, and which parameters aren't
simulated.

## Models from datasheets

**Tools > New Model From Datasheet...** works out a diode or MOSFET model from a datasheet's
values, and shows what the model gives for each of them. It also takes `.model` lines. To put such
models in a library, export them with the Model Manager.

For a MOSFET, two on resistances (say at 10 V and 4.5 V) tell the channel's resistance from the
constant one in series, so it's right for logic level drive too. The gate charge is better than
the capacitances: a MOSFET's gate-drain capacitance rises a lot when it turns on, and the
simulator's is constant. With the charge, the driver has to supply the right amount in all. The
shape of the edges, temperature and the diode's recovery aren't simulated.

## The starter library

It has models of common diodes, Zener diodes, MOSFETs and transistors, made from the values in
their manufacturers' datasheets. `ts/scripts/libraryParts.ts` has the values, and where they're
from. To change or add parts, edit it, raise the library's version, and run

```bash
npm run libraries
```

in `ts`. (`npm run -s libraries -- --show` also shows what each model gives for the datasheet's
values.) `scripts/libraries.test.ts` runs every model in the simulator and compares.

Where a datasheet has no typical value, the maximum is used, so real parts are usually better.
The comment before each model in the library says so.

## Names

* A library never replaces a model that's already there: built in, saved by you, or from a
  library you added before. The dialog lists the models it left out because of that.
* A circuit is saved with copies of the models it uses, so it works for people who don't have
  the library. If you remove a library, models the open circuit uses stay in that circuit.
