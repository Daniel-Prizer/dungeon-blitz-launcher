package {
 import flash.display.Shape;
 import flash.events.Event;
 import flash.net.Socket;
 // Sends the game's packets once per frame. The game writes and flushes every
 // packet separately, and the Flash plugin starts only one queued write per
 // frame when frames leave it no idle time. A busy fight therefore built a
 // queue of seconds in front of every movement, NPC and teleport packet.
 // Packet bytes and their order never change; only the flush moves to the end
 // of the frame that wrote them, before rendering.
 public class BlitzNet {
  private static var pending:Array=[];
  private static var clock:Shape;
  public static function Sent(socket:Socket):void {
   if(!clock){clock=new Shape();clock.addEventListener(Event.EXIT_FRAME,EndFrame);}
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
  private static function EndFrame(event:Event):void {if(pending.length)Flush();}
 }
}
