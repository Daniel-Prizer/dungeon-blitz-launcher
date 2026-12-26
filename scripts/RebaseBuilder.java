import java.io.*;
import java.util.*;
import com.jpexs.decompiler.flash.SWF;
import com.jpexs.decompiler.flash.abc.ABC;
import com.jpexs.decompiler.flash.abc.types.MethodBody;
import com.jpexs.decompiler.flash.abc.avm2.instructions.AVM2Instruction;
import com.jpexs.decompiler.flash.tags.ABCContainerTag;

// Build-time only. Reapplies the existing reviewed hook operations to hooked
// game methods that upstream changed elsewhere in their bodies. Each operation
// keeps its original anchor checks and expected counts; any other body change
// fails the build. The shipped launcher never runs this.
//   java RebaseBuilder <augmented.swf> <output.swf> Class.method=count ...
public class RebaseBuilder {
 static final Map<String,String> OWNERS=Map.of("Entity","this","ActivePower","var_4","CombatState","var_3","ChatBubble","var_19","class_130","var_19");
 static int track(ABC abc,MethodBody body,String method)throws Exception{
  String[] methods={"Play","method_103","method_748","method_218"};int[] locals={11,6,6,5};
  int n=Arrays.asList(methods).indexOf(method);if(n<0)throw new Exception("No reviewed gain operation for "+method);
  int count=0;
  for(int i=body.getCode().code.size()-1;i>=0;i--){AVM2Instruction inst=body.getCode().code.get(i);
   if(inst.definition.instructionName.equals("setproperty")&&AudioPatchBuilder.name(abc,inst.operands[0]).equals("soundTransform")){
    AudioPatchBuilder.insertAfter(body,i+1,n==0?AudioPatchBuilder.call(abc,"Track",locals[n]):AudioPatchBuilder.call(abc,"TrackStream",1,locals[n]));count++;
   }
  }
  body.max_stack+=3;body.setModified();body.getCode().checkValidOffsets(body);return count;
 }
 static int tick(ABC abc,MethodBody tick){
  int count=0;
  for(int i=tick.getCode().code.size()-1;i>=0;i--)if(tick.getCode().code.get(i).definition.instructionName.equals("returnvoid")){tick.insertAll(i,AudioPatchBuilder.call(abc,"AfterTick"));count++;}
  List<AVM2Instruction> before=new ArrayList<>();
  before.add(AudioPatchBuilder.ins(0x60,abc.constants.getPublicQnameId("BlitzAudio",true)));
  before.add(AudioPatchBuilder.ins(0x46,abc.constants.getPublicQnameId("BeforeTick",true),0));
  before.add(AudioPatchBuilder.ins(0x11,1));
  before.add(AudioPatchBuilder.ins(0x47));
  tick.insertAll(0,before);before.get(2).operands[0]=1;
  tick.max_stack+=1;tick.setModified();tick.getCode().checkValidOffsets(tick);return count;
 }
 static int canvas(ABC abc,MethodBody body)throws Exception{
  byte[] code=body.getCodeBytes().clone();
  if(!Arrays.equals(Arrays.copyOfRange(code,4,21),HexFormat.of().parseHex("100b00009207d20805c20c6310920f6312")))throw new Exception("Canvas entry guard mismatch");
  ByteArrayOutputStream call=new ByteArrayOutputStream();
  for(AVM2Instruction i:new AVM2Instruction[]{AudioPatchBuilder.ins(0x63,18),AudioPatchBuilder.ins(0x60,abc.constants.getPublicQnameId("BlitzDisplay",true)),AudioPatchBuilder.ins(0xd0),AudioPatchBuilder.ins(0x4f,abc.constants.getPublicQnameId("PrepareFrame",true),1)})call.write(i.getBytes());
  if(call.size()>17)throw new Exception("Canvas entry call exceeds reviewed range");
  Arrays.fill(code,4,21,(byte)2);System.arraycopy(call.toByteArray(),0,code,4,call.size());
  body.setCodeBytes(code);body.getCode().checkValidOffsets(body);body.setCodeBytes(code);return 1;
 }
 // Unique position of a reviewed byte sequence; anything else fails the build.
 static int find(byte[] code,String hex)throws Exception{
  byte[] want=HexFormat.of().parseHex(hex);int at=-1;
  for(int i=0;i+want.length<=code.length;i++)if(Arrays.equals(Arrays.copyOfRange(code,i,i+want.length),want)){if(at>=0)throw new Exception("Layout anchor repeats: "+hex);at=i;}
  if(at<0)throw new Exception("Layout anchor missing: "+hex);return at;
 }
 // Main.method_561, the stage layout. Same four edits as DisplayPatchBuilder:
 // the leading debug instructions become the helper calls, the raster-scale
 // ceiling keeps the computed scale, the real stage size returns before the
 // original centering, and the picture clips to the stage. Since December 2026
 // the ceiling is loaderInfo.parameters.maxOverallScale or 1.25; its condition
 // stays and only the final store is dropped.
 static int layout(ABC abc,MethodBody body)throws Exception{
  byte[] code=body.getCodeBytes().clone();int at=2;
  for(int local=0;local<8;local++){AVM2Instruction i=body.getCode().code.get(local+2);
   if(!i.definition.instructionName.equals("debug")||i.operands[2]!=local||i.getAddress()!=at)throw new Exception("Layout entry changed");at+=i.getBytes().length;}
  if(at!=56)throw new Exception("Layout entry range changed");
  int helper=abc.constants.getPublicQnameId("BlitzDisplay",true);ByteArrayOutputStream prefix=new ByteArrayOutputStream();
  for(AVM2Instruction i:new AVM2Instruction[]{AudioPatchBuilder.ins(0xd1),AudioPatchBuilder.ins(0x63,9),AudioPatchBuilder.ins(0xd2),AudioPatchBuilder.ins(0x63,10),
   AudioPatchBuilder.ins(0x60,helper),AudioPatchBuilder.ins(0xd0),AudioPatchBuilder.ins(0x4f,abc.constants.getPublicQnameId("Attach",true),1),
   AudioPatchBuilder.ins(0x60,helper),AudioPatchBuilder.ins(0xd1),AudioPatchBuilder.ins(0x46,abc.constants.getPublicQnameId("Width",true),1),AudioPatchBuilder.ins(0x73),AudioPatchBuilder.ins(0xd5),
   AudioPatchBuilder.ins(0x60,helper),AudioPatchBuilder.ins(0xd2),AudioPatchBuilder.ins(0x46,abc.constants.getPublicQnameId("Height",true),1),AudioPatchBuilder.ins(0x73),AudioPatchBuilder.ins(0xd6)})prefix.write(i.getBytes());
  if(prefix.size()>54)throw new Exception("Layout helper calls exceed reviewed range");
  Arrays.fill(code,2,56,(byte)2);System.arraycopy(prefix.toByteArray(),0,code,2,prefix.size());
  // dup, iftrue +3, pop, pushdouble 1.25, convert_d, setlocal3 -> pop
  int cap=find(code,"752a11030000292f1575d7");code[cap+10]=0x29;
  // Math.min(param1, param2*1.5) and Math.min(param2, param1/1.5)
  int width=find(code,"d1d22f09a2468b0602756309"),height=find(code,"d2d12f09a3468b060275630a");
  Arrays.fill(code,width+1,width+5,(byte)2);code[width+1]=(byte)0xd1;
  Arrays.fill(code,height+1,height+5,(byte)2);code[height+1]=(byte)0xd2;
  // The centering starts right after "this.var_2102 = true".
  int center=find(code,"d02661a528")+5;
  body.setCodeBytes(code);int position=body.getCode().adr2pos(center);
  AVM2Instruction first=body.getCode().code.get(position);
  if(first.getAddress()!=center||!first.definition.instructionName.equals("getlex")||!AudioPatchBuilder.name(abc,first.operands[0]).equals("parent"))throw new Exception("Layout centering changed");
  body.insertAll(position,new ArrayList<>(Arrays.asList(AudioPatchBuilder.ins(0x62,9),AudioPatchBuilder.ins(0xd5),AudioPatchBuilder.ins(0x62,10),AudioPatchBuilder.ins(0xd6))));
  if(body.max_regs<11)throw new Exception("Layout locals changed");
  body.max_stack=Math.max(body.max_stack,4);body.setModified();body.getCode().checkValidOffsets(body);return 1;
 }
 // Connection.SendPacket: "socket.flush()" becomes "BlitzNet.Sent(socket)". The
 // writes before it, their order and every branch stay as they were.
 static int send(ABC abc,MethodBody body)throws Exception{
  int count=0;
  for(int i=body.getCode().code.size()-1;i>0;i--){AVM2Instruction inst=body.getCode().code.get(i);
   if(!inst.definition.instructionName.equals("callpropvoid")||!AudioPatchBuilder.name(abc,inst.operands[0]).equals("flush"))continue;
   AVM2Instruction socket=body.getCode().code.get(i-1);
   if(inst.operands[1]!=0||!socket.definition.instructionName.equals("getproperty")||!AudioPatchBuilder.name(abc,socket.operands[0]).equals("socket"))throw new Exception("Unreviewed flush");
   AudioPatchBuilder.insertAfter(body,i+1,Arrays.asList(AudioPatchBuilder.ins(0x60,abc.constants.getPublicQnameId("BlitzNet",true)),AudioPatchBuilder.ins(0x2b),AudioPatchBuilder.ins(0x4f,abc.constants.getPublicQnameId("Sent",true),1)));
   body.removeInstruction(i);count++;
  }
  body.max_stack+=1;body.setModified();body.getCode().checkValidOffsets(body);return count;
 }
 // Connection.method_205 closes the socket: send what this frame wrote first.
 static int close(ABC abc,MethodBody body)throws Exception{
  int closes=0;for(AVM2Instruction i:body.getCode().code)if(i.definition.instructionName.equals("callpropvoid")&&AudioPatchBuilder.name(abc,i.operands[0]).equals("close"))closes++;
  if(closes!=1)throw new Exception("Unreviewed connection close");
  body.insertAll(0,new ArrayList<>(Arrays.asList(AudioPatchBuilder.ins(0x60,abc.constants.getPublicQnameId("BlitzNet",true)),AudioPatchBuilder.ins(0x4f,abc.constants.getPublicQnameId("Flush",true),0))));
  body.max_stack=Math.max(body.max_stack,1);body.setModified();body.getCode().checkValidOffsets(body);return 1;
 }
 // JPEXS finds methods by trait name; an instance constructor has none.
 static MethodBody find(ABC abc,String cls,String method){
  if(!method.equals("iinit"))return abc.findBodyByClassAndName(cls,method);
  int index=abc.findClassByName(cls);return index<0?null:abc.findBody(abc.instance_info.get(index).iinit_index);
 }
 public static void main(String[] args)throws Exception{
  SWF swf=new SWF(new FileInputStream(args[0]),false);int changed=0;
  for(ABCContainerTag tag:swf.getAbcList()){
   ABC abc=tag.getABC();if(abc.findBodyByClassAndName("Main","method_561")==null)continue;
   Map<Integer,byte[]> original=new HashMap<>();for(MethodBody b:abc.bodies)original.put(b.method_info,b.getCodeBytes().clone());
   Set<Integer> edited=new HashSet<>();
   for(int k=2;k<args.length;k++){
    String[] spec=args[k].split("=");String[] parts=spec[0].split(java.util.regex.Pattern.quote("."));int expected=Integer.parseInt(spec[1]);
    MethodBody body=find(abc,parts[0],parts[1]);if(body==null)throw new Exception("Missing "+spec[0]);
    int count;
    if(spec[0].equals("Game.method_1946"))count=canvas(abc,body);
    else if(spec[0].equals("Main.method_561"))count=layout(abc,body);
    else if(spec[0].equals("Connection.SendPacket"))count=send(abc,body);
    else if(spec[0].equals("Connection.method_205"))count=close(abc,body);
    else if(spec[0].equals("SoundManager.method_1017"))count=tick(abc,body);
    else if(parts[0].equals("SoundManager"))count=track(abc,body,parts[1]);
    else if(parts[0].equals("Room"))count=AudioPatchBuilder.wrap(abc,body,null,true);
    else if(OWNERS.containsKey(parts[0]))count=AudioPatchBuilder.wrap(abc,body,OWNERS.get(parts[0]),false);
    else throw new Exception("No reviewed rebase operation for "+spec[0]+"; review it manually");
    if(count!=expected)throw new Exception("Reviewed hook count changed: "+spec[0]+" "+count+" != "+expected);
    edited.add(body.method_info);System.out.println("Rebased "+spec[0]+" ("+count+")");
   }
   for(MethodBody b:abc.bodies)if(!edited.contains(b.method_info)&&!Arrays.equals(original.get(b.method_info),b.getCodeBytes()))throw new Exception("Unrelated method changed: "+b.method_info);
   ((com.jpexs.decompiler.flash.tags.Tag)tag).setModified(true);changed++;
  }
  if(changed!=1)throw new Exception("Expected unique main ABC");
  try(OutputStream out=new FileOutputStream(args[1])){swf.saveTo(out);}
 }
}
