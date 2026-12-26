package {
 import flash.display.Bitmap;
 import flash.display.BitmapData;
 import flash.display.Sprite;
 import flash.events.Event;
 import flash.geom.Rectangle;
 import flash.net.Socket;
 import flash.utils.getTimer;
 // Test-only. Sends like the game: several small packets in every busy frame,
 // first with one flush per packet (the original), then through BlitzNet.
 public class DungeonBlitz extends Sprite {
  private static const BUSY:int=25;
  private static const PACKETS:int=8;
  private static const PHASE:int=5000;
  private var socket:Socket;
  private var pixels:BitmapData;
  private var batched:Boolean=false;
  private var started:int=0;
  private var sequence:int=0;
  private var ticks:int=0;
  private var calm:int=0;
  public function DungeonBlitz(){if(stage)setup();else addEventListener(Event.ADDED_TO_STAGE,setup);}
  private function setup(event:Event=null):void {
   stage.scaleMode="noScale";stage.align="TL";stage.frameRate=100;
   pixels=new BitmapData(1884,1093,false,0x484955);addChild(new Bitmap(pixels));
   connect();
  }
  private function connect():void {
   socket=new Socket();socket.addEventListener(Event.CONNECT,connected);
   socket.connect("127.0.0.1",int(loaderInfo.parameters.port));
  }
  private function connected(event:Event):void {
   sequence=0;started=getTimer();write("MODE "+(batched?"batched":"direct"));
   addEventListener(Event.ENTER_FRAME,frame);
  }
  private function write(text:String):void {
   socket.writeUTFBytes(text+"\n");
   if(batched)BlitzNet.Sent(socket);else socket.flush();
  }
  private function frame(event:Event):void {
   var now:int=getTimer();++ticks;
   pixels.fillRect(new Rectangle((ticks*7)%1800,0,80,1093),ticks*7919);
   for(var i:int=0;i<PACKETS;i++)write("P "+(sequence++)+" "+new Date().time);
   while(getTimer()-now<BUSY){}
   if(now-started<PHASE)return;
   removeEventListener(Event.ENTER_FRAME,frame);calm=0;addEventListener(Event.ENTER_FRAME,finish);
  }
  private function finish(event:Event):void {
   if(++calm<40)return;
   removeEventListener(Event.ENTER_FRAME,finish);
   // The game may write a packet and close the connection in the same frame.
   write("END "+sequence);
   if(batched)BlitzNet.Flush();
   socket.close();
   if(!batched){batched=true;connect();}
  }
 }
}
