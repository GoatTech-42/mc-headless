time set noon
gamerule minecraft:advance_time false
weather clear
gamerule minecraft:advance_weather false
difficulty peaceful
fill -10 90 -8 10 90 70 smooth_stone
fill -4 91 21 -4 94 42 oak_fence
fill 4 91 21 4 94 42 oak_fence
fill -10 91 21 -5 91 21 oak_fence
fill 5 91 21 10 91 21 oak_fence
fill -10 91 42 -5 91 42 oak_fence
fill 5 91 42 10 91 42 oak_fence
setblock -2 91 14 smooth_stone_slab[type=bottom]
setblock -1 91 14 smooth_stone_slab[type=bottom]
setblock -2 91 15 stone_stairs[facing=south]
setblock -1 91 15 stone_stairs[facing=south]
setblock 2 91 18 oak_door[facing=south,half=lower]
setblock 2 92 18 oak_door[facing=south,half=upper]
fill -7 91 62 -6 94 62 yellow_concrete
fill 6 91 62 7 94 62 blue_concrete
fill -8 91 9 -8 93 19 sea_lantern
fill 8 91 9 8 93 19 sea_lantern
setblock 0 92 1 sea_lantern
setblock -1 92 1 white_concrete
setblock -2 92 1 black_concrete
kill @e[tag=mch_course_sheep]
summon sheep -5.5 91 22.5 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:0b}
summon sheep 5.5 91 22.5 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:0b}
summon sheep -6.5 91 24.3 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:1b}
summon sheep 6.5 91 24.3 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:1b}
summon sheep -5.5 91 26.1 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:2b}
summon sheep 5.5 91 26.1 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:2b}
summon sheep -6.5 91 27.9 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:3b}
summon sheep 6.5 91 27.9 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:3b}
summon sheep -5.5 91 29.7 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:0b}
summon sheep 5.5 91 29.7 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:0b}
summon sheep -6.5 91 31.5 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:1b}
summon sheep 6.5 91 31.5 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:1b}
summon sheep -5.5 91 33.3 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:2b}
summon sheep 5.5 91 33.3 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:2b}
summon sheep -6.5 91 35.1 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:3b}
summon sheep 6.5 91 35.1 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:3b}
summon sheep -5.5 91 36.9 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:0b}
summon sheep 5.5 91 36.9 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:0b}
summon sheep -6.5 91 38.7 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:1b}
summon sheep 6.5 91 38.7 {NoAI:1b,PersistenceRequired:1b,Tags:["mch_course_sheep"],Color:1b}
clear @s
give @s minecraft:stone 32
give @s minecraft:oak_planks 32
give @s minecraft:iron_pickaxe 1
tp @s 0.5 91 3.5 180 0
say MCH_COURSE_SETUP_DONE
