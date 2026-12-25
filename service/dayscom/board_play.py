"""Local, bounded co-play for a verified 15 by 15 board in the active tab."""
import re

from .tool_diagnostics import hint

SIDES = ("black", "white")
DIRECTIONS = ((1,0), (0,1), (1,1), (1,-1))
ASK_PLAY = re.compile(r"五子棋|一起(?:玩|下)|陪我(?:玩|下)|你先下|轮到你|我下完|继续下|接着下")
FOLLOW = re.compile(r"^(?:你|请你|那你|好[，, ]*)?(?:继续|接着来|重试|下一手|下吧|接着下|下一个|再试)(?:吧|啊|呀|哦|啦|叭|[。！!，, ])*$")
CORRECT = re.compile(r"(?:没(?:有)?|未)(?:真的|实际)?(?:调用|使用|操作|下|点)|(?:调用|使用).{0,14}(?:工具|browser use).{0,8}(?:看|检查)",re.I)
STOP = re.compile(r"不玩|先不|不要|停下|停止|别下|等一下|不要操作|不需要|怎么|为何|为什么|如何|规则|教程|复盘|分析一下")
END_PLAY = re.compile(r"不玩|停下|停止|别下|不要(?:继续|操作|下)")


def requested_play(text, prior):
    if STOP.search(text):
        return False
    recent = list(reversed(prior[-6:]))
    if ASK_PLAY.search(text) and re.search(r"一起|陪我|对弈|对局|先下|继续下|接着下|轮到你|我下完|你下",text):
        return True
    if not FOLLOW.match(text.strip()):
        return False
    for item in recent:
        if STOP.search(item):
            break
        if ASK_PLAY.search(item):
            return True
    return False


def coords(cell):
    return ord(cell[0])-65,int(cell[1:])-1


def strength(point, stones):
    score=0
    for dx,dy in DIRECTIONS:
        length=1
        for direction in (-1,1):
            x,y=point
            while (x+direction*dx,y+direction*dy) in stones:
                x+=direction*dx
                y+=direction*dy
                length+=1
        score+=10**min(length,5)
    return score


def finished(board):
    for side in SIDES:
        stones=set(map(coords,board[side]))
        for x,y in stones:
            for dx,dy in DIRECTIONS:
                if all((x+i*dx,y+i*dy) in stones for i in range(1,5)):
                    return True
    return len(board["black"])+len(board["white"])>=225


def choose_cell(board):
    own=set(map(coords,board[board["next"]]))
    other=set(map(coords,board["white" if board["next"]=="black" else "black"]))
    def evaluate(point):
        x,y=point
        return (strength(point,own)*11 + strength(point,other)*10, -((x-7)**2+(y-7)**2))
    point=max(((x,y) for x in range(15) for y in range(15) if (x,y) not in own|other),key=evaluate)
    return chr(65+point[0])+str(point[1]+1)


def board_summary(board):
    def cells(side):
        return "、".join(board[side][:12]) or "无"
    return f"当前棋盘有 {len(board['black'])} 枚黑子、{len(board['white'])} 枚白子。黑子位置（最多列 12 枚）{cells('black')}，白子位置 {cells('white')}。"


async def play_board(app, context, *, inspect_only=False):
    """The host owns the hand-off. Only registered tools can observe or send input."""
    async def action(name,target="",value=""):
        return await app.page_tool(context,"browser",dict(action=name,target=target,value=value))

    moves=[]
    def report(reason):
        previous="已在棋盘上核实我的落点 "+"、".join(moves)+"。" if moves else ""
        return previous+reason

    async def inspect():
        reply=await action("board_read")
        if not reply["ok"] and reply["error"]["code"]=="PAGE_LOADING":
            reply=await action("board_read")
        return reply

    first=await inspect()
    if not first["ok"]:
        return report(hint(first["error"]["code"]))
    board=first["data"]
    if not board.get("available"):
        return None
    if inspect_only:
        return board_summary(board)
    if context.mode=="ask" or not context.web.get("chrome"):
        return board_summary(board)+"请开启 Browser Use 并选择询问执行或自由执行，才能让我落子。"
    request=context.browser_evidence.request
    observed_page=(board["tab_id"],board["sequence"],context.web.get("chromeGeneration"))
    previous=app.board_sessions.get(context.conversation)
    if re.search("我(?:执黑|先下)|你执白", request):
        side="white"
    elif re.search("我执白|你执黑",request):
        side="black"
    elif previous and previous[0]==observed_page:
        _,side,known=previous
        if not all(set(known[color]).issubset(board[color]) for color in SIDES):
            app.board_sessions.pop(context.conversation,None)
            return "棋盘已重置或棋子发生变化。请重新指定谁先下。"
    elif FOLLOW.match(request.strip()):
        return "当前页面没有可续接的对局。请指定双方执色或谁先下。"
    elif re.search("你先下",request) and (board["black"] or board["white"]):
        return "当前棋盘已经开局。请指定我执黑还是执白。"
    else:
        side=board["next"]
    correction=1
    while True:
        if (board["tab_id"],board["sequence"])!=observed_page[:2]:
            return report("页面已经变化，接力已停止。")
        app.board_sessions[context.conversation]=(observed_page,side,board)
        if finished(board):
            app.board_sessions.pop(context.conversation,None)
            return report("棋盘上已出现连五或棋盘已满，接力结束。")
        if board["next"]==side:
            cell=choose_cell(board)
            step=await action("board_play",board["board_id"],cell)
            if not step["ok"]:
                code=step["error"]["code"]
                if code=="BOARD_CHANGED" and correction:
                    correction-=1
                    fresh=await inspect()
                    if fresh["ok"] and fresh["data"].get("available"):
                        current=fresh["data"]
                        if all(current[color]==board[color] for color in SIDES):
                            board=current
                            continue
                return report(hint(code))
            board=step["data"]
            if not board.get("verified") or board.get("cell")!=cell:
                return report("未能核实新棋子，已暂停接力。")
            moves.append(cell)
            app.board_sessions[context.conversation]=(observed_page,side,board)
            if finished(board):
                app.board_sessions.pop(context.conversation,None)
                return report("棋盘上已出现连五或棋盘已满，接力结束。")
            if len(moves)>=4:
                return report("本次接力已达到四手上限。")
            continue
        if app.scene_waits.counts.get(context.run_id,0)>=3:
            return report("本次接力已达到三次等待上限。")
        response=await app.page_tool(context,"scene_wait",dict(kind="browser_input",seconds=45,value=0))
        if not response["ok"]:
            return report(hint(response["error"]["code"]))
        if response["data"]["status"]!="ready":
            return report("等了 45 秒，接力已暂停。")
        fresh=await inspect()
        if not fresh["ok"] or not fresh["data"].get("available"):
            return report("暂时读不到完整棋盘，接力已暂停。")
        current=fresh["data"]
        opponent="white" if side=="black" else "black"
        if current[side]!=board[side] or not set(board[opponent]).issubset(current[opponent]) or len(current[opponent])>len(board[opponent])+1:
            return report("局面已重置或多处改变，请重新确认双方执子。")
        board=current
