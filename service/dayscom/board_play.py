"""Local, bounded co-play for a verified 15 by 15 board in the active tab."""
import json
import re

from .tool_diagnostics import hint

SIDES = ("black", "white")
DIRECTIONS = ((1,0), (0,1), (1,1), (1,-1))
GOMOKU = re.compile(r"五子棋|gomoku|five[ -]in[ -]a[ -]row",re.I)
ASK_PLAY = re.compile(r"五子棋|一起(?:玩|下)|陪我(?:玩|下)|来下(?:棋|吧)|我们(?:两个|俩).{0,4}(?:下|玩)|你先下|轮到你|我下完|新一局|重新开局|继续下|接着下")
FOLLOW = re.compile(r"^(?:你|请你|那你|好[，, ]*)?(?:继续|接着来|重试|下一手|下吧|接着下|下一个|再试|轮到你|(?:我)?(?:点|下|落子)完|(?:我)?(?:点|下)好了|关闭)(?:了|吧|啊|呀|哦|啦|叭|[。！!，, ])*$")
CURRENT_BOARD = re.compile(r"(?:在|用)(?:我.{0,7})?(?:这个|当前|现在的)(?:界面|页面|网页|棋盘).{0,6}下|我们(?:两个|俩)下|继续.{0,4}下棋")
CORRECT = re.compile(r"(?:没(?:有)?|未)(?:真的|实际)?(?:调用|使用|操作|下|点)|(?:调用|使用).{0,14}(?:工具|browser use).{0,8}(?:看|检查)",re.I)
STOP = re.compile(r"不玩|先不|不要|停下|停止|别下|等一下|不要操作|不需要|怎么|为何|为什么|如何|规则|教程|复盘|分析一下")
END_PLAY = re.compile(r"不玩|停下|停止|别下|不要(?:继续|操作|下)")
NEW_GAME = re.compile(r"新一局|重新开局|重新开始下")
BEFORE_CLICK = {"BOARD_CHANGED","INVALID_ARGUMENT","PERMISSION_DENIED","APPROVAL_EXPIRED",
                "USER_TURN_REQUIRED","BROWSER_TARGET_BUSY","BROWSER_PAUSED"}


def requested_play(text, prior, *, active=False, title=""):
    if STOP.search(text):
        return False
    recent = list(reversed(prior[-10:]))
    if not (active or GOMOKU.search(title) or GOMOKU.search(text) or any(GOMOKU.search(item) for item in recent)):
        return False
    if ASK_PLAY.search(text) and re.search(r"一起|陪我|对弈|对局|来下|先下|继续下|接着下|轮到你|我下完|你下|新一局|重新开局|我们两个下",text):
        return True
    if not (FOLLOW.fullmatch(text.strip()) or CURRENT_BOARD.search(text)):
        return False
    if active:
        return True
    for item in recent:
        if END_PLAY.search(item):
            break
        if ASK_PLAY.search(item) or CURRENT_BOARD.search(item):
            return True
    return False


def load_board(storage, conversation):
    row=storage.db.execute("SELECT state FROM browser_board_state WHERE conversation_id=?",(conversation,)).fetchone()
    return json.loads(row["state"]) if row else None


def clear_board(storage, conversation):
    with storage.db as db:
        db.execute("DELETE FROM browser_board_state WHERE conversation_id=?",(conversation,))


def store_board(storage, conversation, board, side, pending=None):
    state={key:board[key] for key in ("tab_id","document_id","black","white")}
    state.update(side=side,pending=pending)
    with storage.db as db:
        db.execute("INSERT INTO browser_board_state VALUES(?,?) ON CONFLICT(conversation_id) "
                   "DO UPDATE SET state=excluded.state",(conversation,json.dumps(state)))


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
        return await action("board_read")

    first=await inspect()
    if not first["ok"]:
        return report(hint(first["error"]["code"]))
    board=first["data"]
    if not board.get("available"):
        if inspect_only:
            return None
        if board.get("origin")=="https://gomoku.plyyard.com":
            return "读不到同屏五子棋盘。请打开 Plyyard 的同屏棋盘（gomoku.plyyard.com/zh/board/）或切回原来的棋局。"
        return "当前页没有可确认的 15×15 同屏棋盘。请打开双人棋盘或切回原局。"
    if inspect_only:
        return board_summary(board)
    if context.mode=="ask" or not context.web.get("chrome"):
        return board_summary(board)+"请开启 Browser Use 并选择询问执行或自由执行，才能让我落子。"
    request=context.browser_evidence.request
    observed_page=(board["tab_id"],board["document_id"],board["sequence"])
    previous=load_board(app.storage,context.conversation)
    explicit_side=None
    if re.search("我(?:执黑|先下)|你执白",request):
        explicit_side="white"
    elif re.search("我执白|你执黑",request):
        explicit_side="black"
    new_game=bool(NEW_GAME.search(request))
    if new_game and (board["black"] or board["white"]):
        return "当前棋盘还有棋子。请打开空棋盘再开始新一局。"
    if previous and not new_game:
        if (previous["tab_id"],previous["document_id"])!=observed_page[:2]:
            return "前一局的页面已更换。请切回原标签，或在空棋盘上明确开始新一局。"
        side=explicit_side or previous["side"]
        if not all(set(previous[color]).issubset(board[color]) for color in SIDES):
            return "当前棋盘缺少上一局已经核实的棋子。请恢复原局，或明确开始新一局。"
        pending=previous["pending"]
        if pending and pending not in board[previous["side"]]:
            if not re.search("继续|重试|你下",request):
                return "上一手没有完成核实，请确认棋盘上的落点后说「继续」。"
    elif explicit_side:
        side=explicit_side
    elif board["black"] or board["white"]:
        return "当前棋盘已经开局。请指定我执黑还是执白。"
    elif FOLLOW.fullmatch(request.strip()) and not new_game:
        return "当前是空棋盘，未找到可续接的局面。请指定谁先下。"
    else:
        side="black"
    correction=1
    while True:
        if (board["tab_id"],board["document_id"],board["sequence"])!=observed_page:
            return report("页面已经变化，接力已停止。")
        store_board(app.storage,context.conversation,board,side)
        if finished(board):
            return report("棋盘上已出现连五或棋盘已满，接力结束。")
        if board["next"]==side:
            cell=choose_cell(board)
            store_board(app.storage,context.conversation,board,side,pending=cell)
            step=await action("board_play",board["board_id"],cell)
            if not step["ok"]:
                code=step["error"]["code"]
                if code in BEFORE_CLICK:
                    store_board(app.storage,context.conversation,board,side)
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
            store_board(app.storage,context.conversation,board,side)
            if finished(board):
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
