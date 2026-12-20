"""Read the fixed, one-row 768×432 sidebar only when every glyph matches.

The small font masks are drawn from the shape of Minecraft's default 1x HUD
font. Never digit-guess or look at central/left-side payout notifications.
"""
import re

MASKS = {
    '$': ('..#..','.####','#....','.###.','....#','####.','..#..','.....'),
    '0': ('.###.','#...#','#..##','#.#.#','##..#','#...#','.###.','.....'),
    '1': ('..#..','.##..','..#..','..#..','..#..','..#..','#####','.....'),
    '2': ('.###.','#...#','....#','..##.','.#...','#...#','#####','.....'),
    '3': ('.###.','#...#','....#','..##.','....#','#...#','.###.','.....'),
    '4': ('...##','..#.#','.#..#','#...#','#####','....#','....#','.....'),
    '5': ('#####','#....','####.','....#','....#','#...#','.###.','.....'),
    '6': ('..##.','.#...','#....','####.','#...#','#...#','.###.','.....'),
    '7': ('#####','#...#','....#','...#.','..#..','..#..','..#..','.....'),
    '8': ('.###.','#...#','#...#','.###.','#...#','#...#','.###.','.....'),
    '9': ('.###.','#...#','#...#','.####','....#','...#.','.##..','.....'),
    '.': ('.','.','.','.','.','.','#','.'),
    ',': ('.','.','.','.','.','.','#','#'),
    'K': ('#...#','#..#.','###..','#..#.','#...#','#...#','#...#','.....'),
    'M': ('#...#','##.##','#.#.#','#...#','#...#','#...#','#...#','.....'),
    'B': ('####.','#...#','####.','#...#','#...#','#...#','####.','.....'),
    'T': ('#####','..#..','..#..','..#..','..#..','..#..','..#..','.....'),
}
MONEY = re.compile(r'^\$(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?[KMBT]?$')


def read_sidebar_rgb(raw, width=768, height=432):
    if (width,height)!=(768,432) or len(raw)!=width*height*3:
        return None
    y=210
    def is_ink(x,j,green):
        i=((y+j)*width+x)*3
        r,g,b=raw[i:i+3]
        return (g>=248 and r<7 and b<7) if green else (min(r,g,b)>=248 and max(r,g,b)-min(r,g,b)<5)
    def fits(x,glyph,green):
        return all(is_ink(x+i,j,green)==(cell=='#') for j,line in enumerate(MASKS[glyph]) for i,cell in enumerate(line))
    def clear(start,end):
        return all(not is_ink(x,j,True) and not is_ink(x,j,False) for x in range(start,end) for j in range(8))
    found=[]
    for dollar in range(650,756):
        if not fits(dollar,'$',True) or not clear(dollar+5,dollar+10):
            continue
        cursor=dollar+10
        chars=[]
        while cursor<764 and len(chars)<20:
            match=[]
            for c in MASKS:
                end=cursor+len(MASKS[c][0])
                if c!='$' and end<=764 and (end==764 or clear(end,end+1)) and fits(cursor,c,False):
                    match.append(c)
            if len(match)!=1:
                break
            c=match[0];chars.append(c);cursor+=len(MASKS[c][0]);
            if cursor == 764:
                token='$'+''.join(chars)
                if MONEY.fullmatch(token) and clear(764,768): found.append(token)
                break
            if not clear(cursor,cursor+1):break
            cursor+=1
    return found[0] if len(found)==1 else None
