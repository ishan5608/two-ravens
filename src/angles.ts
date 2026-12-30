/** The ways Huginn looks at a change. Each is a job of its own, because small models do one narrow job well and long lists badly. */
export interface Angle { id: string; name: string; job: string; example: string }

export const TRIAL_RULES = `A trial is a small Python module:
- INPUTS: a list of 15 to 60 inputs. Keep them plain: numbers, text, lists, tuples, dicts, or named functions and classes that the trial defines at the top.
- def run(x): uses the project's PUBLIC API with the input x the way a caller would, and returns everything a caller would notice: whole results, the state of objects afterwards, sizes, types. Build objects inside run.

Every input runs on the old and on the new version, each time in a fresh process, and the results are compared. Hundreds more inputs are made from yours by changing one thing at a time: None, empty, other types, upper and lower case, inserted, dropped or repeated pieces, long lists, one-shot iterators. So give varied, realistic starting points, and let run take odd values.
- An exception is a result too: don't catch exceptions, don't check types, don't assert, don't print.
- Never write what you expect. Return the full result instead of True or False.
- Use the project from the outside, as its README does. Prefer what the package offers at its top level, and use inner classes only when nothing else reaches the change. Nothing that starts with an underscore, and no reading of source code. The standard library and the project's own dependencies are installed, nothing else. There is no network.`;

export const ANGLES: Angle[] = [
  {
    id: "values", name: "odd values",
    job: "Call every changed function through the public API, with ordinary arguments for every parameter it has, also the optional ones. Pass each parameter in several ways: left out, None, the default, and different types that a caller could reasonably pass.",
    example: `from shapes import area, scale

def double(n):
    return n * 2

class Side:
    def __init__(self, n):
        self.n = n
    def __float__(self):
        return float(self.n)

INPUTS = [
    (area, (3, 4), {}), (area, (3, 4), {"unit": None}), (area, (0, 2.5), {"unit": "cm"}), (area, (Side(3), 4), {}),
    (scale, ([1, 2, 3], double), {}), (scale, ([1, 2, 3], None), {}), (scale, ((), double), {}), (scale, ("abc", double), {}),
]

def run(x):
    function, arguments, options = x
    result = function(*arguments, **options)
    return type(result).__name__, list(result) if hasattr(result, "__iter__") else result`,
  },
  {
    id: "removed", name: "removed lines",
    job: "Look only at the lines that were removed or replaced. For each one, ask which input needed exactly that line: a default, a None, an early return, a check that came first, an accepted type, a conversion, a copy. Write each trial around inputs that depend on that line, and start it with a comment that quotes the line.",
    example: `# removed: "if unit is None: unit = self.default_unit"
from shapes import Ruler

INPUTS = [(default, unit, length) for default in ("cm", "in", None) for unit in (None, "", "cm", "in") for length in (0, 1, 2.5)]

def run(x):
    default, unit, length = x
    ruler = Ruler(default_unit=default)
    return ruler.measure(length, unit=unit), ruler.default_unit`,
  },
  {
    id: "sizes", name: "sizes and limits",
    job: "Vary how much there is: nothing, 1, 2, 3, just below, at and just above every limit or number in the code, and thousands. Add new things, add the same things again, and remove some. Compare the whole content and the order, not only the length.",
    example: `from shapes import Grid

INPUTS = [(count, again, gone) for count in (0, 1, 2, 3, 7, 8, 9, 31, 32, 33, 100, 1000, 5000) for again in (0, 1, count) for gone in (0, 1)]

def run(x):
    count, again, gone = x
    grid = Grid()
    for i in range(count):
        grid.add(i)
    for i in range(again):
        grid.add(i)
    for i in range(min(gone, count)):
        grid.remove(i)
    items = list(grid)
    return len(grid), len(items), sum(1 for i in range(count) if i in grid), items[:5], items[-5:]`,
  },
  {
    id: "state", name: "state and copies",
    job: "Treat the objects the change touches as things with a life: change every public attribute and option after creation, then use, copy, deep copy, pickle, print, compare, hash or reuse them, and look at every public attribute afterwards. Do the same with the objects it holds: set a public attribute of a part (thing.part.option = value) and see whether it survives. Do this for every public attribute of every part, not only for the ones the diff names. Call things twice. Check that arguments and shared objects are left alone.",
    example: `import copy, pickle
from shapes import Rule

CHANGES = [None, ("strict", True), ("strict", False), ("label", "x"), ("limit", 0)]
WAYS = ["same", "copy", "deepcopy", "pickle", "from text"]
INPUTS = [(text, change, way) for text in ("a > 1", "a > 1, b < 2", "") for change in CHANGES for way in WAYS]

def run(x):
    text, change, way = x
    rule = Rule(text)
    if change:
        setattr(rule, *change)
    other = {"same": lambda: rule, "copy": lambda: copy.copy(rule), "deepcopy": lambda: copy.deepcopy(rule),
             "pickle": lambda: pickle.loads(pickle.dumps(rule)), "from text": lambda: Rule(str(rule))}[way]()
    return str(other), other.strict, other.label, other.limit, other == rule, [other.accepts(n) for n in (0, 1, 2)]`,
  },
  {
    id: "mixes", name: "combinations",
    job: "Combine options, features and kinds of input that meet in the changed code: itertools.product over 3 to 5 lists of choices, up to 300 combinations per trial. Bugs hide where two features are used together that nobody tried together. One list of choices must come from outside the diff: go through the surrounding function and the project's documentation, and take the options and features that also pass through the changed lines, such as priorities, defaults, filters, wildcards or removal markers.",
    example: `import itertools
from shapes import render

INPUTS = list(itertools.product(
    [None, 0, 5, 40], ["left", "right", None], ["", "*", "ab"], [[], ["a"], ["a", 1, None], [["b"], "a"]]))

def run(x):
    width, side, fill, data = x
    return render(data, width=width, side=side, fill=fill)`,
  },
  {
    id: "texts", name: "text in pieces",
    job: "If the changed code reads, writes or splits text (a parser, a format, a path, a pattern), build many texts from pieces with itertools.product: every keyword in lower and upper case and in its longer forms, quotes with special signs inside them, comments, nesting, repeated parts, signs and operators at the start of each part, odd spacing and line ends. If the change is about a keyword or sign, write every valid construct in which it may stand, as the format's own manual would show it: also inside brackets and other constructs, spread over several lines, and with a longer expression that starts with the same sign. Broken text shows little, so most texts must be valid. Return the whole parsed structure. If the change has nothing to do with text, vary the kinds of objects that go in instead.",
    example: `import itertools
from shapes import load

STARTS = ["set", "SET", "set all", "unset", ""]
VALUES = ["1", "-1", "[1, [2]]", "'a # b'", "\\"it's\\"", "x.x", "# note\\n1", "(1)"]
ENDS = ["", ";", "\\n", " # end", ";;"]
INPUTS = [f"{start} width = {value}{end}" for start, value, end in itertools.product(STARTS, VALUES, ENDS)]

def run(x):
    result = load(x)
    return [(type(item).__name__, str(item)) for item in result], str(result)`,
  },
];
