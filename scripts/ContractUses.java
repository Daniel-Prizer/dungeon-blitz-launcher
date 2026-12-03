import java.io.*;
import java.util.*;
import com.jpexs.decompiler.flash.SWF;
import com.jpexs.decompiler.flash.abc.ABC;
import com.jpexs.decompiler.flash.abc.avm2.AVM2Code;
import com.jpexs.decompiler.flash.abc.types.MethodBody;
import com.jpexs.decompiler.flash.abc.types.traits.*;
import com.jpexs.decompiler.flash.tags.ABCContainerTag;

// Build-time only. Lists every constant-pool entry a method body depends on:
// instruction operands, exception types/names and activation traits. The
// runtime compares those entries semantically; it never scans opcodes.
//   java ContractUses <swf> <out.json> Class.method=<method id> ...
public class ContractUses {
 public static void main(String[] args)throws Exception{
  Map<Integer,String> kinds=Map.of(AVM2Code.DAT_MULTINAME_INDEX,"multinames",AVM2Code.DAT_STRING_INDEX,"strings",AVM2Code.DAT_INT_INDEX,"ints",AVM2Code.DAT_UINT_INDEX,"uints",AVM2Code.DAT_DOUBLE_INDEX,"doubles",AVM2Code.DAT_NAMESPACE_INDEX,"namespaces");
  ABC abc=null;
  for(ABCContainerTag t:new SWF(new FileInputStream(args[0]),false).getAbcList())if(t.getABC().findBodyByClassAndName("Main","method_561")!=null)abc=t.getABC();
  if(abc==null)throw new Exception("Missing Main");
  List<String> out=new ArrayList<>();
  for(int k=2;k<args.length;k++){
   String[] spec=args[k].split("=");
   MethodBody body=abc.findBody(Integer.parseInt(spec[1]));if(body==null)throw new Exception("Missing "+args[k]);
   TreeSet<String> uses=new TreeSet<>();
   for(var instruction:body.getCode().code)for(int n=0;n<instruction.definition.operands.length;n++){String pool=kinds.get(instruction.definition.operands[n]);if(pool!=null&&instruction.operands[n]>0)uses.add("[\""+pool+"\","+instruction.operands[n]+"]");}
   for(var e:body.exceptions){if(e.type_index>0)uses.add("[\"multinames\","+e.type_index+"]");if(e.name_index>0)uses.add("[\"multinames\","+e.name_index+"]");}
   for(Trait trait:body.traits.traits){uses.add("[\"multinames\","+trait.name_index+"]");if(trait instanceof TraitSlotConst&&((TraitSlotConst)trait).type_index>0)uses.add("[\"multinames\","+((TraitSlotConst)trait).type_index+"]");}
   out.add("\""+spec[0]+"\":["+String.join(",",uses)+"]");
  }
  try(var w=new PrintWriter(args[1])){w.println("{"+String.join(",",out)+"}");}
 }
}
