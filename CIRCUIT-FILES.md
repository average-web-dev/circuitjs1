# Circuit files, for scripts and LLMs

Circuits are XML text files, so they can be written and changed with any editor. What that can't
show is what's connected to what, and what the circuit does. The circuit tool does, without a
browser. In `ts/`:

```bash
npm run -s circuit -- describe FILE
npm run -s circuit -- check FILE...
npm run -s circuit -- simulate FILE --time=1m --samples=20 --probe=n1,#3.i
npm run -s circuit -- elements mosfet
npm run -s circuit -- convert OLDFILE
npm run -s circuit -- model mosfet MYFET vth=1.5 ron=22m@10,25m@5
```

* **describe** lists the parts with their values, where their pins are, and which net each pin is
  on. `#3` is the fourth part in the file, not counting models. Net `0` is ground.
* **check** reports what's wrong, like a pin in the middle of a wire or a simulation that stops,
  and exits with status 1 if anything is. Notes, like open pins, may be on purpose.
* **simulate** runs the circuit from reset, and gives each probe's minimum, maximum, average and
  last value, and samples. A probe is a net's voltage (`n1`), a part's voltage or current (`#3.v`,
  `#3.i`), or the voltage at one of its pins or the current into it (`#3.gate.v`, `#3.gate.i`).
  Without `--probe`, it's all nets.
* **elements** lists the kinds of parts, each as it'd be in a file, with its pins. Give it a word
  to look for. This is the way to find out what a part's element and attributes are.
* **convert** turns a file in the old text format (starting with `$`) into XML.
* **model** makes a model from a datasheet's values, or from a SPICE file (`model spice FILE`).
  Without arguments it says how.

`describe` and `simulate` can give JSON, with `--json`.

A good way to change a circuit: `describe` it, edit the file, `check` it, and `simulate` it to see
that it does what it should.

## Format

This switches a 10 ohm load at 12 V with a MOSFET, driven with 5 V at 20 kHz:

```xml
<cir f="1" ts="1e-7">
  <mm nm="MYFET" f="0" vt="1.5" be="56" cgs="5.1e-9" cgd="5e-10" rd="0.0199" rg="2" sb="1" bd="1"/>
  <R x="96 192 48 192" f="0" wf="2" fr="20000" maxv="2.5" bias="2.5" dutyCycle="0.5"/>
  <r x="96 192 192 192" f="0" r="10"/>
  <f x="192 192 256 192" f="0" mo="MYFET"/>
  <g x="256 208 256 240" f="0"/>
  <r x="256 176 256 96" f="0" r="10"/>
  <R x="256 96 256 64" f="0" wf="0" maxv="12"/>
</cir>
```

* `<cir>`: `ts` is the time step in seconds. `f` is a sum of options: 1 shows the current, 2 uses
  the small grid, 64 adapts the time step.
* Each part has `x="x1 y1 x2 y2"`, its two end points. x goes right and y goes **down**.
  Coordinates should be multiples of 16, or 8 with the small grid.
* Pins are connected if they're at the **same point**. `<w x="..." f="0"/>` is a wire, which only
  connects at its two ends. To connect to the middle of one, split it there.
* Not all pins are at the end points: this MOSFET from 192,192 to 256,192 has its source at 256,208
  and its drain at 256,176. `describe` and `elements` say where they are.
* `f` holds a part's own options. Values are plain numbers in SI units, like `1e-9`, not `1n`.
* `<g>` is ground. `<R>` is a voltage relative to ground with one pin, and `<v>` a voltage source
  with two. Their `wf` is the waveform: 0 DC, 1 sine, 2 square, 3 triangle, 4 sawtooth, 5 pulse.
  `maxv` is the voltage, or for others than DC the amplitude around `bias`, and `fr` the frequency.
* Voltage sources are ideal unless they have an internal resistance, `ir` in ohms, which makes the
  voltage sag with the current. `<Battery>` also has a capacity and runs down. What limits a
  current source (`<i>`) is its maximum voltage, `mv`.
* `mo` is the name of a part's model. A model that isn't built in has to be in the file, before
  the parts using it. [LIBRARIES.md](LIBRARIES.md) describes the models.
* `<o>` elements are scopes, and `<adj>` sliders. They refer to parts by their number
  (`en="3"` or `e="3"`, `#3` in `describe`), so **add new parts at the end** or these will point to the wrong ones.
