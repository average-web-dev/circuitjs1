# Component libraries

A component library is a file of models (diodes, transistors, MOSFETs, relays, subcircuits, ...)
that you add once with **Tools > Component Libraries...** and can then use in every circuit.
It's saved in the browser (IndexedDB), so it also works offline.

You can add one by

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
| `dm` | diode, Zener, LED | `is` saturation current, `rs` series resistance, `n` emission coefficient, `bv` breakdown voltage (0 = none), `fi` forward current rating |
| `tm` | bipolar transistor | `is` saturation current (required), `nf` `nr` emission coefficients, `br` reverse beta, `vaf` `var` **1 /** Early voltage, `ikf` `ikr` **1 /** roll-off current, `ise` `ne` `isc` `nc` leakage, `cje` `vje` `mje` `cjc` `vjc` `mjc` junction capacitances, `tf` `tr` transit times |
| `mm` | MOSFET, or JFET with `f="1"` | `vt` threshold voltage, `be` beta (A/V²), `la` lambda (1/V), `cgs` `cgd` capacitances, `sb` show bulk, `bd` body diode, `bt` body terminal, `dsy` digital symbol, `sbd` show body diode |
| `rlm` | relay | `in` inductance, `coR` coil resistance, `on` `of` on and off current, `ron` `rof` contact resistances, `sw` switching time, `po` poles, `cs` coil style |
| `clm` | custom logic | `in` `o` inputs and outputs (comma separated), `if` info text; the rules are the element's text |
| `plm` | pin layout of a chip | made with the pin layout editor |
| `ccm` | subcircuit | see below |

`f` holds flags, normally `0`. A transistor's gain (hFE), and whether it's NPN or PNP or a
MOSFET is N or P channel, is set on the part in the circuit and isn't part of its model.

A subcircuit (`ccm`) is `sx` by `sy` units in size. Each `ext` is a pin: its name `nm`, the node
`nd` it's connected to, its side `sd` (0 top, 1 bottom, 2 left, 3 right) and its position `ps`
along that side. The other elements are the parts inside, written as in a circuit file, but with
`nn`, the nodes their terminals are connected to, in place of a position. Node 0 is ground.
`mo` names the model of a part. It's much easier to draw a subcircuit and export it than to
write one by hand.

## Names

* A library never replaces a model that's already there: built in, saved by you, or from a
  library you added before. The dialog lists the models it left out because of that.
* A circuit is saved with copies of the models it uses, so it works for people who don't have
  the library. If you remove a library, models the open circuit uses stay in that circuit.
