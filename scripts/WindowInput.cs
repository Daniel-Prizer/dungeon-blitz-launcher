using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Test-only: posts mouse/keyboard messages to one owned game HWND on the guarded
// private test desktop. Reads commands from stdin so secrets never reach argv:
//   move x y | down x y | up x y | key vk | keydown vk | keyup vk | text <chars> | sleep ms
static class WindowInput {
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,int length,out int needed);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code,uint type);
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  static string Desktop(uint thread){var value=new StringBuilder(256);int needed;return GetUserObjectInformation(GetThreadDesktop(thread),2,value,512,out needed)?value.ToString():"";}
  [StructLayout(LayoutKind.Sequential)] struct Rect {public int left,top,right,bottom;}
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w,out Rect r);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr w);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w,StringBuilder s,int n);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr w,uint cmd);
  delegate bool EnumProc(IntPtr w,IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f,IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  static IntPtr window;
  static IntPtr Point(int x,int y){return new IntPtr((y<<16)|(x&0xffff));}
  static IntPtr KeyParam(uint vk,bool up){uint scan=MapVirtualKey(vk,0);long l=1|(scan<<16);if(vk==0x23||vk==0x24||vk==0x25||vk==0x26||vk==0x27||vk==0x28||vk==0x2e)l|=1L<<24;if(up)l|=(1L<<30)|(1L<<31);return new IntPtr(l);}
  // winit tracks WM_MOUSELEAVE; on the private desktop the real cursor is never over
  // the window, so every button message is preceded by its own fresh pointer moves.
  static void Pointer(int x,int y,IntPtr buttons){PostMessage(window,0x200,buttons,Point(x+1,y));PostMessage(window,0x200,buttons,Point(x,y));}
  static void Key(uint vk,bool down,bool up){if(down)PostMessage(window,0x100,new IntPtr(vk),KeyParam(vk,false));if(up){Thread.Sleep(30);PostMessage(window,0x101,new IntPtr(vk),KeyParam(vk,true));}}
  static int Main(string[] args){
    string expected=Environment.GetEnvironmentVariable("BLITZ_PRIVATE_DESKTOP");
    if(args.Length!=2||expected==null||!expected.StartsWith("BlitzTest-")||Desktop(GetCurrentThreadId())!=expected)return 9;
    if(args[0]=="find"){uint want=uint.Parse(args[1]);EnumWindows((w,l)=>{uint pid;GetWindowThreadProcessId(w,out pid);if(pid==want&&IsWindowVisible(w)){var c=new StringBuilder(256);GetClassName(w,c,256);Rect r;GetClientRect(w,out r);Console.WriteLine("window "+w+" "+c+" "+r.right+"x"+r.bottom);if(c.ToString()=="Window Class"&&r.right>0){window=w;return false;}}return true;},IntPtr.Zero);if(window==IntPtr.Zero)return 11;args[0]=window.ToInt64().ToString();Console.WriteLine("hwnd "+args[0]);}
    window=new IntPtr(long.Parse(args[0]));uint owner;uint thread=GetWindowThreadProcessId(window,out owner);
    if(owner!=uint.Parse(args[1])||Desktop(thread)!=expected)return 10;
    string line;
    while((line=Console.ReadLine())!=null){
      int space=line.IndexOf(' ');string op=space<0?line:line.Substring(0,space),rest=space<0?"":line.Substring(space+1);
      string[] p=rest.Split(' ');
      switch(op){
        case "move":Pointer(int.Parse(p[0]),int.Parse(p[1]),IntPtr.Zero);break;
        case "drag":Pointer(int.Parse(p[0]),int.Parse(p[1]),new IntPtr(1));break;
        case "down":Pointer(int.Parse(p[0]),int.Parse(p[1]),IntPtr.Zero);PostMessage(window,0x201,new IntPtr(1),Point(int.Parse(p[0]),int.Parse(p[1])));break;
        case "up":Pointer(int.Parse(p[0]),int.Parse(p[1]),new IntPtr(1));PostMessage(window,0x202,IntPtr.Zero,Point(int.Parse(p[0]),int.Parse(p[1])));break;
        case "click":{int x=int.Parse(p[0]),y=int.Parse(p[1]);Pointer(x,y,IntPtr.Zero);PostMessage(window,0x201,new IntPtr(1),Point(x,y));PostMessage(window,0x200,new IntPtr(1),Point(x,y+1));PostMessage(window,0x200,new IntPtr(1),Point(x,y));PostMessage(window,0x202,IntPtr.Zero,Point(x,y));break;}
        case "key":Key(uint.Parse(p[0]),true,true);break;
        case "keydown":Key(uint.Parse(p[0]),true,false);break;
        case "keyup":Key(uint.Parse(p[0]),false,true);break;
        case "text":
          foreach(char c in rest){short scan=VkKeyScan(c);uint vk=(uint)(scan&0xff);bool shift=(scan&0x100)!=0;
            if(shift)PostMessage(window,0x100,new IntPtr(0x10),KeyParam(0x10,false));
            PostMessage(window,0x100,new IntPtr(vk),KeyParam(vk,false));PostMessage(window,0x102,new IntPtr(c),KeyParam(vk,false));
            Thread.Sleep(20);PostMessage(window,0x101,new IntPtr(vk),KeyParam(vk,true));
            if(shift)PostMessage(window,0x101,new IntPtr(0x10),KeyParam(0x10,true));Thread.Sleep(20);}
          break;
        case "check":{Rect r;GetClientRect(window,out r);var c=new StringBuilder(256);GetClassName(window,c,256);var ch=GetWindow(window,5);var cc=new StringBuilder(256);if(ch!=IntPtr.Zero)GetClassName(ch,cc,256);
          Console.WriteLine("info "+r.right+"x"+r.bottom+" enabled="+IsWindowEnabled(window)+" class="+c+" child="+ch+" childClass="+cc+" post="+PostMessage(window,0,IntPtr.Zero,IntPtr.Zero));break;}
        case "unicode":foreach(char c in rest){IntPtr l=new IntPtr(1);PostMessage(window,0x100,new IntPtr(0xE7),l);PostMessage(window,0x102,new IntPtr(c),l);Thread.Sleep(15);PostMessage(window,0x101,new IntPtr(0xE7),new IntPtr(1|(1L<<30)|(1L<<31)));Thread.Sleep(15);}break;
        case "chars":foreach(char c in rest){short scan=VkKeyScan(c);PostMessage(window,0x102,new IntPtr(c),KeyParam((uint)(scan&0xff),false));Thread.Sleep(25);}break;
        case "keys":foreach(char c in rest){short scan=VkKeyScan(c);uint vk=(uint)(scan&0xff);bool shift=(scan&0x100)!=0;
            if(shift){PostMessage(window,0x100,new IntPtr(0x10),KeyParam(0x10,false));Thread.Sleep(10);}
            PostMessage(window,0x100,new IntPtr(vk),KeyParam(vk,false));Thread.Sleep(20);PostMessage(window,0x101,new IntPtr(vk),KeyParam(vk,true));
            if(shift){Thread.Sleep(10);PostMessage(window,0x101,new IntPtr(0x10),KeyParam(0x10,true));}Thread.Sleep(20);}break;
        case "sleep":Thread.Sleep(int.Parse(p[0]));break;
      }
      Console.WriteLine("ok");
    }
    return 0;
  }
}
