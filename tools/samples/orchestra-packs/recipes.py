"""What is in the packs. All recordings are CC0; `sets` says which folder, how many octaves its file names are
off, and its dynamics from soft to loud (as patterns).

An instrument plays `keys` (lowest, highest, step). Each of its layers is played by `players`: a set, one of its dynamics (0 the
softest recorded, 1 the loudest), and where the player sits. `keys` of a player: silent below the first, full from the second
to the third, silent above the last. `near` 1 takes the second nearest recording: the same key played by somebody else."""

VSCO, CELLO, BASS = 'vsco', 'karoryfer-bigcat.cello', 'dsmolken.double-bass'
VSCO_BY = ('VS Chamber Orchestra: Community Edition, recorded by Sam Gossner and Simon Dalzell, samples cut by Elan Hickler / '
           'Soundemote (Versilian Studios), CC0 1.0')
CELLO_BY = 'Karoryfer x bigcat cello, played by Kamila Borowiak (Karoryfer Lecolds and bigcat instruments), CC0 1.0'
BASS_BY = 'D. Smolken Rubner double bass, played by D. Smolken, CC0 1.0'

SETS = {
    'violins': (f'{VSCO}/Strings/Violin Section/susVib', 1, ['v1', 'v2']),
    'violas': (f'{VSCO}/Strings/Viola Section/susvib', 1, ['v1', 'v2']),
    'celli': (f'{VSCO}/Strings/Cello Section/susvib', 1, ['v1', 'v3']),
    'contrabass': (f'{VSCO}/Strings/Solo Contrabass/SusVib', 1, ['v1', 'v3']),
    'violin': (f'{VSCO}/Strings/Solo Violin/Arco Vib', 0, ['p', 'f']),
    'horn': (f'{VSCO}/Brass/F Horn/sus', 1, ['v1', 'v2', 'v3', 'v4']),
    'trombone': (f'{VSCO}/Brass/Tenor Trombone/sus', 1, ['v1', 'v2', 'v3']),
    'tuba': (f'{VSCO}/Brass/Tuba/sus', 1, ['v1', 'v2', 'v3']),
    'trumpet': (f'{VSCO}/Brass/Trumpet/sus', 1, ['v1', 'v3']),
    'flute': (f'{VSCO}/Woodwinds/Flute/susvib', 1, ['v1']),
    'flute-plain': (f'{VSCO}/Woodwinds/Flute/susNV', 1, ['v1']),
    'oboe': (f'{VSCO}/Woodwinds/Oboe/Vib', 1, ['v1', 'v3']),
    'clarinet': (f'{VSCO}/Woodwinds/Clarinet/susLong', 1, ['v1', 'v2', 'v3']),
    'cello': (f'{CELLO}/Samples/sus', 1, ['p', 'mp', 'mf', 'f']),
    'pizz': (f'{BASS}/pizz', 0, ['p[a-d]', 'm[a-d]', 'f[a-d]']),
}

# recordings that wander in colour or pitch: their key has its other dynamics
SKIP = ['BKCtbss_SusVib_D1_v1']


def section(*players):
    return [dict(zip(('set', 'dyn', 'near', 'pan', 'gain', 'keys'), p)) for p in players]


def strings(d):
    return section(('violins', d, 0, -.45, 0, (53, 64, 110, 120)), ('violins', d, 1, -.15, -2, (56, 67, 110, 120)),
                   ('violas', d, 0, .15, -1, (46, 52, 76, 90)), ('violas', d, 1, .3, -4, (46, 55, 70, 82)),
                   ('celli', d, 0, .4, 0, (20, 30, 57, 74)), ('celli', d, 1, .1, -4, (33, 38, 52, 64)),
                   ('contrabass', d, 0, .3, -1, (20, 28, 38, 48)))


def horns(d):
    return section(('horn', d, 0, -.3, 0, None), ('horn', d, 1, .5, -4, None), ('horn', d, 2, 0, -6, None))


def brass(d):
    return section(('tuba', d, 0, .35, 0, (20, 28, 41, 55)), ('trombone', d, 0, .3, 0, (31, 40, 60, 74)),
                   ('trombone', d, 1, .05, -3, (33, 44, 58, 70)), ('horn', d, 0, -.4, 0, (38, 48, 74, 84)),
                   ('horn', d, 1, -.15, -2, (40, 52, 74, 84)), ('trumpet', d * .5, 0, .15, -4, (62, 72, 96, 100)))


def alone(name, d, **k):
    return [dict(set=name, dyn=d, near=0, pan=0, gain=0, keys=None, **k)]


COMMON = {'attack': .15, 'even': .75, 'after': .5, 'least': 2.5, 'fade': .4, 'solo': True, 'range': 20, 'width': 1}

INSTRUMENTS = [
    dict(COMMON, pack='rig-strings', id='warm-strings', trim=2.6, name='Warm Strings', category='strings', keys=(28, 97, 3), solo=False,
         attack=.4, even=.85, after=.9, least=3.5, fade=1.5, release=.3, range=8, tone=[('shelf', 3500, -3), ('bell', 400, .6, 1)],
         layers=[((0, 52), strings(0)), ((53, 92), strings(0) + strings(1)), ((93, 127), strings(1))], by=[VSCO_BY]),
    dict(COMMON, pack='rig-strings', id='solo-cello', trim=6.5, name='Solo Cello', category='strings', keys=(36, 84, 3), attack=.16,
         after=.45, least=1.6, fade=.35, release=.14, range=13, vibrato=dict(rate=5.3, cents=14, swell=1.0, start=.3, grow=.9), takes=2,
         rounds=2, tone=[('shelf', 5000, -2)],
         layers=[(v, alone('cello', d, pick=p)) for v, d in (((0, 40), 0), ((41, 70), 1 / 3), ((71, 100), 2 / 3), ((101, 127), 1))
                 for p in ('_d', '_g')], by=[CELLO_BY]),
    dict(COMMON, pack='rig-strings', id='solo-violin', trim=6.5, name='Solo Violin', category='strings', keys=(55, 93, 3), attack=.2,
         even=1, after=.8, least=3.5, fade=.5, release=.14, range=13, tone=[('shelf', 4500, -2.5)],
         layers=[((0, 74), alone('violin', 0)), ((75, 127), alone('violin', 1))], by=[VSCO_BY]),
    dict(COMMON, pack='rig-brass', id='french-horns', trim=5.7, name='French Horns', category='brass', keys=(34, 79, 3), solo=False, attack=.16,
         after=.8, least=5, fade=1.2, release=.16, range=13, together=10, drift=(.8, 6), settle=(.25, .85),
         layers=[((0, 45), horns(.2)), ((46, 85), horns(.55)), ((86, 127), horns(1))], by=[VSCO_BY]),
    dict(COMMON, pack='rig-brass', id='warm-brass', trim=5.5, name='Warm Brass', category='brass', keys=(28, 82, 3), solo=False, attack=.16,
         after=.8, least=5, fade=1.2, release=.16, range=13, together=10, drift=(.8, 5), settle=(.25, .85),
         tone=[('shelf', 3500, -2)],
         layers=[((0, 45), brass(.2)), ((46, 85), brass(.5)), ((86, 127), brass(1))], by=[VSCO_BY]),
    dict(COMMON, pack='rig-brass', id='solo-horn', trim=5.8, name='Solo Horn', category='brass', keys=(34, 79, 3), attack=.12, release=.13, range=13,
         layers=[((0, 45), alone('horn', .2)), ((46, 85), alone('horn', .55)), ((86, 127), alone('horn', 1))], by=[VSCO_BY]),
    dict(COMMON, pack='rig-woodwinds', id='solo-flute', range=12, trim=5.6, name='Solo Flute', category='woodwinds', keys=(60, 96, 3), attack=.1, release=.1,
         layers=[((0, 60), alone('flute-plain', 0, vibrato=dict(rate=4.9, cents=7, swell=1.6, start=.35, grow=.9))),
                 ((61, 127), alone('flute', 0))], by=[VSCO_BY]),
    dict(COMMON, pack='rig-woodwinds', id='solo-oboe', range=12, trim=5.3, name='Solo Oboe', category='woodwinds', keys=(58, 89, 3), attack=.1, release=.1,
         layers=[((0, 70), alone('oboe', 0)), ((71, 127), alone('oboe', 1))], by=[VSCO_BY], tone=[('shelf', 5000, -2)]),
    dict(COMMON, pack='rig-woodwinds', id='solo-clarinet', range=12, trim=5, name='Solo Clarinet', category='woodwinds', keys=(50, 89, 3), attack=.1,
         release=.1, layers=[((0, 45), alone('clarinet', 0)), ((46, 85), alone('clarinet', .5)), ((86, 127), alone('clarinet', 1))],
         by=[VSCO_BY]),
    dict(COMMON, pack='rig-bass', id='upright-bass', trim=8, name='Upright Bass', category='bass', keys=(24, 57, 3), plucked=True, release=.07,
         takes=4, range=18, layers=[(v, alone('pizz', d, pick=p)) for v, d in (((0, 50), 0), ((51, 95), .5), ((96, 127), 1))
                                    for p in ('a.', 'b.', 'c.', 'd.')], by=[BASS_BY]),
    dict(COMMON, pack='rig-bass', id='bowed-bass', trim=4.8, name='Bowed Bass', category='bass', keys=(28, 58, 3), attack=.25, even=.85, after=.8,
         least=3, fade=.5, release=.18, range=10, layers=[((0, 74), alone('contrabass', 0)), ((75, 127), alone('contrabass', 1))],
         by=[VSCO_BY]),
]
