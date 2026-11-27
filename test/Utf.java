import java.io.*;
public class Utf {
    public static void main(String[] a) throws Exception {
        String[] ss = { "abc", "جوال أحمد", "مرحبا 😀 برق", "name\u0000zero", "ملف (1).pdf", "x".repeat(300), "é ñ ü ß", "日本語" };
        for (String s : ss) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            new DataOutputStream(b).writeUTF(s);
            StringBuilder h = new StringBuilder();
            for (byte x : b.toByteArray()) h.append(String.format("%02x", x));
            // الاسم بصيغة base64 للنص ثم hex للبايتات
            System.out.println(java.util.Base64.getEncoder().encodeToString(s.getBytes("UTF-16BE")) + " " + h);
        }
    }
}
