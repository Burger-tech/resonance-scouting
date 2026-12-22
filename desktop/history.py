"""One selected measurement at a time, backed only by local runner samples."""
from __future__ import annotations

import math
import time
import tkinter as tk
from tkinter import ttk

from theme import ACCENT, FIELD, LINE, MUTED, WHITE, Label, Row

WINDOW_MS = 600_000


def readings(doc, now):
    """Rows: time (ms), GPU %, VRAM GiB, CPU %, RAM GiB. Missing counters stay missing."""
    rows = []
    samples = doc.get('samples') if isinstance(doc, dict) else None
    if not isinstance(samples, list):
        return rows
    for row in samples[-121:]:
        if not isinstance(row, list) or len(row) != 5 or type(row[0]) is not int:
            continue
        at = row[0]
        if not 0 <= now - at <= WINDOW_MS or (rows and at <= rows[-1][0]):
            continue
        values = []
        for index, value in enumerate(row[1:]):
            memory = index in (1, 3)
            if type(value) not in (float, int) or not 0 <= value <= (2**40 if memory else 100):
                values.append(None)
            else:
                values.append(value / 1024 if memory else value)
        rows.append((at, *values))
    return rows


def amount(index, value):
    if value is None:
        return '—'
    return f'{value:.1f} GiB' if index in (1, 3) else f'{value:.0f}%'


def clock(ms):
    return time.strftime('%H:%M:%S', time.localtime(ms / 1000))


class UsageHistory:
    """The four current-value tiles also select the line shown below them."""
    def __init__(self, panel, theme, names, height=220):
        family, surface, border, white, muted = theme.font(9)[0], FIELD, LINE, WHITE, MUTED
        self.names, self.font, self.px = names, theme.font(9), theme.px
        self.surface, self.border, self.ink, self.muted = surface, border, white, muted
        self.accent, self.height = ACCENT, theme.px(height)
        self.selected, self.cursor, self.tabular = 0, None, False
        self.rows, self.now, self.gap = [], 0, 45000
        self.tiles = []
        self.frame = Row(panel)
        self.frame.pack(fill='x', pady=(0, theme.px(14)))
        for index, name in enumerate(names):
            self.frame.columnconfigure(index, weight=1, uniform='metric')
            tile = tk.Frame(self.frame, bg=surface, padx=theme.px(12), pady=theme.px(9), highlightthickness=1,
                            highlightbackground=border, highlightcolor=white, takefocus=True, cursor='hand2')
            tile.grid(row=0, column=index, sticky='nsew', padx=(0 if index == 0 else theme.px(4), 0 if index == 3 else theme.px(4)))
            def label(text, font, color):
                widget = tk.Label(tile, text=text, anchor='w', font=font, bg=surface, fg=color)
                widget.pack(fill='x')
                return widget
            label(name, self.font, muted)
            metric = label('—', (family, 15, 'bold'), white)
            detail = label('', self.font, muted)
            self.tiles.append((tile, metric, detail))
            for widget in [tile, *tile.winfo_children()]:
                widget.bind('<Button-1>', lambda _, i=index: self.select(i))
            for key in ('<Return>', '<space>'):
                tile.bind(key, lambda _, i=index: self.select(i))
        heading = Row(panel)
        heading.pack(fill='x')
        self.caption = Label(heading, '', 9)
        self.caption.pack(side='left')
        self.toggle = ttk.Button(heading, text='Table', command=self.switch, style='Small.TButton')
        self.toggle.pack(side='right', pady=(0, 4))
        box = tk.Frame(panel, bg=surface, height=self.height)
        box.pack(fill='x', pady=(theme.px(4), 0))
        box.pack_propagate(False)
        self.plot = tk.Canvas(box, bg=surface, takefocus=True, highlightthickness=1,
                              highlightbackground=surface, highlightcolor=white, cursor='crosshair')
        self.plot.pack(fill='both', expand=True)
        self.plot.bind('<Configure>', lambda _: self.draw())
        self.plot.bind('<Motion>', self.hover)
        for key in ('<Leave>', '<FocusOut>', '<Escape>'):
            self.plot.bind(key, lambda _: self.inspect(None))
        for key, direction in (('<Left>', -1), ('<Right>', 1)):
            self.plot.bind(key, lambda _, d=direction: self.step(d))
        self.plot.bind('<FocusIn>', lambda _: self.step(0))
        self.table = ttk.Frame(box)
        self.grid = ttk.Treeview(self.table, columns=('Time', *names), show='headings', style='Samples.Treeview')
        for name in ('Time', *names):
            self.grid.heading(name, text=name, anchor='center')
            self.grid.column(name, width=88, minwidth=52, anchor='center')
        scroll = ttk.Scrollbar(self.table, command=self.grid.yview)
        self.grid.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        self.grid.pack(fill='both', expand=True)
        self.select(0)

    def select(self, index):
        self.selected = index
        self.cursor = None
        for i, (tile, _, _) in enumerate(self.tiles):
            tile.configure(highlightbackground=self.accent if index == i else self.border)
        if self.tabular:
            self.switch()
        else:
            self.draw()

    def switch(self):
        self.tabular = not self.tabular
        self.toggle.configure(text='Chart' if self.tabular else 'Table')
        self.plot.pack_forget()
        self.table.pack_forget()
        (self.table if self.tabular else self.plot).pack(fill='both', expand=True)
        self.draw()

    def update(self, current, samples, now, interval):
        for (_, value, detail), (text, note) in zip(self.tiles, current):
            value.configure(text=text)
            detail.configure(text=note)
        self.now, self.rows = now, samples
        self.gap = max(1, interval) * 1750 if type(interval) in (float, int) else 26250
        self.draw()

    def step(self, direction):
        if self.rows:
            indices = [row[0] for row in self.rows]
            i = indices.index(self.cursor) + direction if self.cursor in indices else len(indices) - 1
            self.inspect(indices[min(len(indices) - 1, max(0, i))])

    def hover(self, event):
        if self.rows:
            self.inspect(min(self.rows, key=lambda row: abs(self.x(row[0]) - event.x))[0])

    def x(self, at):
        left = self.px(50)
        return left + max(1, self.plot.winfo_width() - left - self.px(14)) * (1 - (self.now - at) / WINDOW_MS)

    def y(self, value):
        top, bottom = self.px(14), self.height - self.px(26)
        return bottom - (bottom - top) * value / self.ceiling

    def inspect(self, at):
        self.plot.delete('cursor')
        self.cursor = at
        if self.tabular:
            return
        label = self.names[self.selected]
        row = next((r for r in self.rows if r[0] == at), None)
        if row is None:
            unit = ' (GiB)' if self.selected in (1, 3) else ''
            self.caption.configure(text=f'{label}{unit}  ·  Last 10 minutes  ·  Select a tile to switch')
            return
        value = row[self.selected + 1]
        self.caption.configure(text=f'{label}  ·  {clock(at)}  ·  {amount(self.selected, value)}')
        x = self.x(at)
        self.plot.create_line(x, self.px(8), x, self.height - self.px(25), fill=self.muted, tags='cursor')
        if value is not None:
            self.dot(x, self.y(value), 'cursor')

    def dot(self, x, y, tag):
        self.plot.create_oval(x - 4, y - 4, x + 4, y + 4, fill=self.accent, outline=self.surface, width=2, tags=tag)

    def draw(self):
        if self.tabular:
            self.caption.configure(text='Local readings  ·  Newest first')
            visible = {str(r[0]) for r in self.rows}
            for key in self.grid.get_children():
                if key not in visible:
                    self.grid.delete(key)
            for at, *values in self.rows:
                if not self.grid.exists(str(at)):
                    self.grid.insert('', 0, iid=str(at), values=(clock(at), *(amount(i, v) for i, v in enumerate(values))))
            return
        canvas = self.plot
        canvas.delete('all')
        series = [(r[0], r[self.selected + 1]) for r in self.rows]
        present = [v for _, v in series if v is not None]
        memory = self.selected in (1, 3)
        self.ceiling = max(2, 2 * math.ceil(max(present, default=0) / 2)) if memory else 100
        right = self.x(self.now)
        def tick(x, y, text, anchor):
            canvas.create_text(x, y, text=text, anchor=anchor, fill=self.muted, font=self.font)
        for value in (0, self.ceiling / 2, self.ceiling):
            y = self.y(value)
            canvas.create_line(self.px(50), y, right, y, fill=self.border)
            tick(self.px(44), y, f'{value:g}' + ('' if memory else '%'), 'e')
        for minutes, anchor in [(10, 'w'), (5, 'center'), (0, 'e')]:
            tick(self.x(self.now - minutes * 60000), self.height - self.px(12), f'−{minutes} min' if minutes else 'Now', anchor)
        previous = None
        for at, value in series:
            if value is None or (previous and at - previous[0] > self.gap):
                if previous:
                    self.dot(*previous[1:], 'endpoint')
                previous = None
            if value is None:
                continue
            x, y = self.x(at), self.y(value)
            if previous:
                canvas.create_line(*previous[1:], x, y, fill=self.accent, width=2)
            previous = (at, x, y)
        if previous:
            self.dot(*previous[1:], 'endpoint')
        if not present:
            tick((self.px(50) + right) / 2, self.height / 2 - self.px(20), 'No readings in the last 10 minutes', 'center')
        self.inspect(self.cursor)
