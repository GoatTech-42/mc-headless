from rendered_sidebar_balance import MASKS, read_sidebar_rgb

def paint(value, y=210, digit=(252,252,252), green=(0,252,0)):
    frame=bytearray(768*432*3)
    x=764-sum(len(MASKS[c][0])+1 for c in value)+1-4
    for c in value:
        ink=green if c=='$' else digit
        for j,row in enumerate(MASKS[c]):
            for i,cell in enumerate(row):
                if cell=='#':
                    pos=((y+j)*768+x+i)*3; frame[pos:pos+3]=bytes(ink)
        x+=len(MASKS[c][0])+1+(4 if c=='$' else 0)
    return frame

assert read_sidebar_rgb(paint('$56.5M'))=='$56.5M'
assert read_sidebar_rgb(paint('$1,203.45K'))=='$1,203.45K'
assert read_sidebar_rgb(paint('$56.5M',y=300)) is None
assert read_sidebar_rgb(paint('$56.5M',green=(252,252,252))) is None
assert read_sidebar_rgb(bytearray(768*432*3)) is None
assert read_sidebar_rgb(paint('$56.5M'),768,433) is None
print('Exact sidebar masks pass valid values and reject off-position, uncolored, blank and wrong-size captures.')
