package {
 import flash.display.Shape;
 import flash.events.Event;
 import flash.net.Socket;
 // Sends the game's packets once per frame. The game writes and flushes every
 // packet separately, and the Flash plugin starts only one queued write per
 // frame when frames leave it no idle time. A busy fight therefore built a
 // queue of seconds in front of every movement, NPC and teleport packet.
 // Packet bytes and their order never change; only the flush moves.
 //
 // The clock starts with the first packet, after the game's own frame loop, so
 // its ENTER_FRAME follows the packets of the same frame. EXIT_FRAME does not
 // work: every gotoAndStop dispatches it again, about sixty times while an area
 // loads, and each of those flushes then waited a frame of its own.
 public class BlitzNet {
  private static var pending:Array=[];
  private static var clock:Shape;
  public static function Sent(socket:Socket):void {
   if(!clock){clock=new Shape();clock.addEventListener(Event.ENTER_FRAME,Frame);}
   if(pending.indexOf(socket)<0)pending.push(socket);
  }
  // Also called before the game closes a connection.
  public static function Flush():void {
   while(pending.length){
    var socket:Socket=pending.shift() as Socket;
    // A socket the server closed meanwhile has nothing left to send.
    try{if(socket&&socket.connected)socket.flush();}catch(closed:Error){}
   }
  }
  private static function Frame(event:Event):void {if(pending.length)Flush();}
 }
}
