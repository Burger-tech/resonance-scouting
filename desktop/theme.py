"""Colors, type and rounded controls for the desktop app. Standard library only."""
from __future__ import annotations

import base64
import struct
import sys
import tkinter as tk
from tkinter import ttk
import zlib

BG, SIDE, CARD, FIELD, LINE = '#0f1013', '#0a0b0d', '#191b20', '#121317', '#2c2f37'
RAISED, HOVER = '#24272e', '#2f333c'
WHITE, TEXT, MUTED = '#f3f4f5', '#c6cad2', '#969cab'
RED, RED_HOVER, RED_DARK = '#cf2734', '#e0394a', '#35191e'
ACCENT = '#ff6b75'
TONES = {'ok': '#4cc38a', 'busy': '#6ea8fe', 'warn': '#f0b429', 'bad': '#ff6b75', 'off': '#969cab'}
FAMILY = 'Segoe UI' if sys.platform == 'win32' else 'Noto Sans'


def dpi_aware():
    """Before Tk starts. Otherwise Windows stretches the window and text looks blurry above 100%."""
    if sys.platform == 'win32':
        import ctypes
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except (AttributeError, OSError):
            pass


def png(width, height, pixel, stretch=(0, 0)):
    """RGBA rows from pixel(x, y), as base64 PNG data for PhotoImage.

    `stretch` repeats the middle column and row that often. ttk tiles the middle of an image, and tiling
    a two-pixel middle over a whole card takes seconds.
    """
    rows = []
    for y in range(height):
        cells = [bytes(pixel(x, y)) for x in range(width)]
        cells[width // 2] *= 1 + stretch[0]
        rows.append(b'\0' + b''.join(cells))
    rows[height // 2] *= 1 + stretch[1]
    raw = b''.join(rows)
    width, height = width + stretch[0], height + stretch[1]

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return base64.b64encode(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
                            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))


def rgb(color):
    return tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))


def shape(width, height, radius, fill, border=None, line=1.0, dot=None, dot_x=None, dot_r=0.0, stretch=(0, 0)):
    """An antialiased rounded rectangle, optionally outlined and with a dot (radio buttons, switches)."""
    fill, border = rgb(fill), rgb(border or fill)
    dot = rgb(dot) if dot else None

    def inside(x, y, inset):
        r = max(0.0, radius - inset)
        dx = max(inset + r - x, x - (width - inset - r), 0.0)
        dy = max(inset + r - y, y - (height - inset - r), 0.0)
        return min(1.0, max(0.0, r - (dx * dx + dy * dy) ** 0.5 + 0.5)) if r else float(inset <= x <= width - inset and inset <= y <= height - inset)

    def pixel(col, row):
        x, y = col + 0.5, row + 0.5
        outer, inner = inside(x, y, 0.0), inside(x, y, line)
        color = [f * inner + b * (1 - inner) for f, b in zip(fill, border)]
        if dot:
            d = min(1.0, max(0.0, dot_r - ((x - (dot_x or width / 2)) ** 2 + (y - height / 2) ** 2) ** 0.5 + 0.5))
            color = [a * (1 - d) + b * d for a, b in zip(color, dot)]
        return [round(c) for c in color] + [round(255 * outer)]
    return png(width, height, pixel, stretch)


class Theme:
    """Creates the ttk styles on one root window and keeps their images alive."""

    def __init__(self, root):
        self.root = root
        self.scale = max(1.0, min(3.0, root.winfo_fpixels('1i') / 96)) if sys.platform == 'win32' else 1.0
        self.images = {}
        root.configure(bg=BG)
        root.option_add('*Menu.background', RAISED)
        root.option_add('*Menu.foreground', WHITE)
        root.option_add('*Menu.activeBackground', RED)
        root.option_add('*Menu.activeForeground', WHITE)
        root.option_add('*Menu.borderWidth', 0)
        self.style = s = ttk.Style(root)
        s.theme_use('clam')
        s.configure('.', font=self.font(10), background=BG, foreground=TEXT, bordercolor=LINE, lightcolor=LINE,
                    darkcolor=LINE, focuscolor=ACCENT, troughcolor=FIELD, insertcolor=WHITE)
        for name, color in (('TFrame', BG), ('Side.TFrame', SIDE), ('In.TFrame', CARD)):
            s.configure(name, background=color)
        p = self.px
        self._image('card', shape(p(24), p(24), p(10), CARD, LINE, p(1), stretch=(400, 300)))
        s.element_create('Card.field', 'image', self.images['card'], border=p(11), width=p(24), height=p(24), sticky='nsew')
        s.layout('Card.TFrame', [('Card.field', {'sticky': 'nsew'})])
        self._button('TButton', RAISED, HOVER, LINE, WHITE)
        self._button('Primary.TButton', RED, RED_HOVER, RED, WHITE)
        self._button('Danger.TButton', RED_DARK, '#4b2026', '#5d2830', ACCENT)
        self._button('Link.TButton', CARD, RAISED, CARD, TEXT)
        self._button('Nav.TButton', SIDE, '#17191e', SIDE, TEXT, background=SIDE)
        self._button('On.Nav.TButton', RAISED, RAISED, RAISED, WHITE, background=SIDE)
        self._button('Choice.TButton', FIELD, '#1e2026', LINE, WHITE)
        self._button('On.Choice.TButton', RED_DARK, RED_DARK, RED, WHITE)
        # The focus ring is for the keyboard. After a click it would only look stuck.
        # Radio buttons and switches use 'alternate' themselves, so theirs is 'invalid'.
        for kind, state in (('TButton', 'alternate'), ('TMenubutton', 'alternate'), ('TRadiobutton', 'invalid'), ('TCheckbutton', 'invalid')):
            root.bind_class(kind, '<<TraverseIn>>', lambda e, state=state: e.widget.state([state]), add='+')
            for event in ('<FocusOut>', '<ButtonPress-1>'):
                root.bind_class(kind, event, lambda e, state=state: e.widget.state(['!' + state]), add='+')
        for name in ('Nav.TButton', 'On.Nav.TButton'):
            s.configure(name, anchor='w', padding=(p(14), p(9)))
        s.configure('Small.TButton', padding=(p(10), p(4)), font=self.font(9))
        s.configure('Choice.TButton', anchor='w', padding=(p(14), p(9)))
        for state, border in (('field', LINE), ('field-focus', ACCENT)):
            self._image(state, shape(p(20), p(20), p(7), FIELD, border, p(1), stretch=(300, 20)))
        s.element_create('App.field', 'image', self.images['field'], ('focus', self.images['field-focus']), border=p(8), padding=0, width=p(20), height=p(20), sticky='nsew')
        s.layout('TEntry', [('App.field', {'sticky': 'nsew', 'children': [('Entry.padding', {'sticky': 'nsew', 'children': [
            ('Entry.textarea', {'sticky': 'nsew'})]})]})])
        s.configure('TEntry', padding=(p(10), p(8)), foreground=WHITE, background=CARD, selectbackground=RED, selectforeground=WHITE)
        s.map('TEntry', foreground=[('readonly', TEXT), ('disabled', MUTED)])
        self._indicators()
        self._button('TMenubutton', RAISED, HOVER, LINE, WHITE)
        s.layout('TMenubutton', [('TMenubutton.box', {'sticky': 'nsew', 'children': [('Menubutton.padding', {'sticky': 'nsew', 'children': [
            ('Menubutton.indicator', {'side': 'right', 'sticky': ''}), ('Menubutton.label', {'side': 'left', 'sticky': 'w'})]})]})])
        s.configure('TMenubutton', padding=(p(12), p(8)), arrowcolor=MUTED, arrowsize=p(5), arrowpadding=(p(8), 0, 0, 0))
        for key, color in (('trough', RAISED), ('bar', ACCENT)):
            self._image(key, shape(p(8), p(6), p(3), color, stretch=(300, 0)))
            s.element_create(f'App.{key}.' + ('trough' if key == 'trough' else 'pbar'), 'image', self.images[key], border=(p(3), 0), padding=0, width=p(8), height=p(6), sticky='ew')
        s.layout('Horizontal.TProgressbar', [('App.trough.trough', {'sticky': 'ew', 'children': [('App.bar.pbar', {'side': 'left', 'sticky': ''})]})])
        s.configure('Horizontal.TProgressbar', background=CARD)
        s.layout('Vertical.TScrollbar', [('Vertical.Scrollbar.trough', {'sticky': 'ns', 'children': [
            ('Vertical.Scrollbar.thumb', {'expand': '1', 'sticky': 'nswe'})]})])
        s.configure('Vertical.TScrollbar', background=HOVER, troughcolor=BG, bordercolor=BG, lightcolor=HOVER, darkcolor=HOVER,
                    gripcount=0, width=p(9), arrowsize=p(9))
        s.map('Vertical.TScrollbar', background=[('active', MUTED), ('disabled', BG)], lightcolor=[('disabled', BG)], darkcolor=[('disabled', BG)])
        s.configure('Samples.Treeview', fieldbackground=FIELD, background=FIELD, foreground=TEXT, borderwidth=0, rowheight=p(24), font=self.font(9))
        s.map('Samples.Treeview', background=[('selected', RAISED)], foreground=[('selected', WHITE)])
        s.configure('Samples.Treeview.Heading', background=RAISED, foreground=MUTED, relief='flat', font=self.font(9), padding=p(4))
        s.map('Samples.Treeview.Heading', background=[('active', RAISED)])

    def px(self, n):
        return max(1, round(n * self.scale))

    @staticmethod
    def font(size, bold=False, family=FAMILY):
        return (family, size, 'bold') if bold else (family, size)

    def _image(self, key, data):
        self.images[key] = tk.PhotoImage(master=self.root, data=data)
        return self.images[key]

    def _button(self, name, fill, hover, border, ink, background=CARD):
        p, s = self.px, self.style
        size, radius, line = p(24), p(8), p(1)
        normal, over, focus, off = (self._image(f'{name}-{state}', shape(size, size, radius, f, b, w, stretch=(100, 20))) for state, f, b, w in (
            ('normal', fill, border, line), ('hover', hover, border, line), ('focus', hover, WHITE, p(1.5)), ('off', fill, border, line)))
        element = name + '.box'
        s.element_create(element, 'image', normal, ('disabled', off), ('pressed', normal), ('alternate', focus), ('active', over),
                         border=p(9), padding=0, width=size, height=size, sticky='nsew')
        s.layout(name, [(element, {'sticky': 'nsew', 'children': [('Button.padding', {'sticky': 'nsew', 'children': [
            ('Button.label', {'sticky': 'nsew'})]})]})])
        s.configure(name, background=background, foreground=ink, padding=(p(14), p(8)), font=self.font(10), anchor='center', borderwidth=0)
        s.map(name, foreground=[('disabled', '#6a6f7b')], background=[])

    def _indicators(self):
        p, s = self.px, self.style
        side = p(18)
        for key, fill, border, dot in (('radio', FIELD, MUTED, None), ('radio-on', RED, RED, WHITE)):
            self._image(key, shape(side, side, side / 2, fill, border, p(1.5), dot, side / 2, p(3.5)))
        width, height = p(36), p(20)
        for key, fill, border, dot, at in (('switch', FIELD, MUTED, MUTED, height / 2), ('switch-on', RED, RED, WHITE, width - height / 2)):
            self._image(key, shape(width, height, height / 2, fill, border, p(1.5), dot, at, p(6)))
        for kind, image in (('TRadiobutton', 'radio'), ('TCheckbutton', 'switch')):
            element = kind + '.mark'
            s.element_create(element, 'image', self.images[image], ('selected', self.images[image + '-on']), sticky='w')
            s.layout(kind, [('Checkbutton.padding', {'sticky': 'nsew', 'children': [
                (element, {'side': 'left', 'sticky': 'w'}),
                ('Checkbutton.focus', {'side': 'left', 'sticky': 'w', 'children': [('Checkbutton.label', {'sticky': 'nsew'})]})]})])
            s.configure(kind, background=CARD, foreground=TEXT, padding=(0, p(5)), focuscolor=CARD, indicatormargin=p(4))
            s.map(kind, background=[], focuscolor=[('invalid', WHITE)], foreground=[('active', WHITE), ('selected', WHITE), ('disabled', MUTED)])


def surface(widget):
    """The background a child of this widget sits on."""
    return getattr(widget, 'tone', BG)


class Card(ttk.Frame):
    tone = CARD

    def __init__(self, parent, theme, title='', pad=18):
        super().__init__(parent, style='Card.TFrame', padding=theme.px(pad))
        self.theme = theme
        self.head = None
        if title:
            self.head = Row(self)
            self.head.pack(fill='x', pady=(0, theme.px(8)))
            Label(self.head, title, 12, WHITE, bold=True).pack(side='left')


class Row(tk.Frame):
    """A plain strip that keeps its parent's background."""
    def __init__(self, parent, **options):
        self.tone = surface(parent)
        super().__init__(parent, bg=self.tone, **options)


class Label(tk.Label):
    """Text that wraps to the width it's given."""
    def __init__(self, parent, text='', size=10, color=TEXT, bold=False, wrap=False, **options):
        super().__init__(parent, text=text, bg=options.pop('bg', surface(parent)), fg=color, font=Theme.font(size, bold),
                         justify='left', anchor='w', padx=0, pady=0, bd=0, **options)
        if wrap:
            self.bind('<Configure>', self._wrap)

    def _wrap(self, event):
        width = max(80, event.width - 2)
        if abs(int(str(self.cget('wraplength'))) - width) > 1:
            self.configure(wraplength=width)


class Pill(tk.Frame):
    """A colored dot and a word: the state at a glance, never color alone."""
    def __init__(self, parent, theme):
        self.tone = surface(parent)
        super().__init__(parent, bg=self.tone)
        size = theme.px(9)
        self.dot = tk.Canvas(self, width=size, height=size, bg=surface(parent), highlightthickness=0)
        self.mark = self.dot.create_oval(1, 1, size - 1, size - 1, outline='', fill=TONES['off'])
        self.dot.pack(side='left', padx=(0, theme.px(6)))
        self.word = Label(self, '', 10, TEXT, bold=True)
        self.word.pack(side='left')

    def set(self, word, tone):
        self.word.configure(text=word)
        self.dot.itemconfigure(self.mark, fill=TONES[tone])


class Scroll(tk.Frame):
    """A page body that scrolls only when it doesn't fit."""
    tone = BG

    def __init__(self, parent, theme):
        super().__init__(parent, bg=BG)
        self.canvas = tk.Canvas(self, bg=BG, highlightthickness=0, yscrollincrement=theme.px(20))
        self.bar = ttk.Scrollbar(self, orient='vertical', command=self.canvas.yview)
        self.canvas.configure(yscrollcommand=self._moved)
        self.canvas.pack(side='left', fill='both', expand=True)
        self.body = tk.Frame(self.canvas, bg=BG)
        self.body.tone = BG
        self.item = self.canvas.create_window(0, 0, anchor='nw', window=self.body)
        self.body.bind('<Configure>', lambda _: self._fit())
        self.canvas.bind('<Configure>', lambda _: self._fit())

    def _moved(self, first, last):
        self.bar.set(first, last)
        needed = float(first) > 0 or float(last) < 1
        if needed and not self.bar.winfo_manager():
            self.bar.place(relx=1, rely=0, relheight=1, anchor='ne')  # over the margin, so nothing reflows
        elif not needed:
            self.bar.place_forget()

    def _fit(self):
        width, height = self.canvas.winfo_width(), self.canvas.winfo_height()
        self.canvas.itemconfigure(self.item, width=width)
        self.canvas.configure(scrollregion=(0, 0, width, max(height, self.body.winfo_reqheight())))

    def wheel(self, steps):
        if self.body.winfo_reqheight() > self.canvas.winfo_height():
            self.canvas.yview_scroll(steps, 'units')

    def reveal(self, widget):
        """Keep keyboard focus on screen."""
        total = max(1, self.body.winfo_reqheight())
        top, visible = widget.winfo_rooty() - self.body.winfo_rooty(), self.canvas.winfo_height()
        first = self.canvas.canvasy(0)
        if top < first or top + widget.winfo_height() > first + visible:
            self.canvas.yview_moveto(max(0, top - visible / 3) / total)
