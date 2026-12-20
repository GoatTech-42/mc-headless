package local.hmc.money;

import java.util.List;
import java.util.Objects;

final class BalanceFixture {
    private static void balance(String expected, String title, String player, String... rows) {
        String actual = DonutBalance.parseBalance(List.of(rows), title, player);
        if (!Objects.equals(expected, actual)) throw new AssertionError("Expected " + expected + ", got " + actual);
    }

    private static void sidebar(String expected, String title, DonutBalance.SidebarLine... rows) {
        String actual = DonutBalance.parseSidebar(List.of(rows), title, "DemoUser");
        if (!Objects.equals(expected, actual)) throw new AssertionError("Expected " + expected + ", got " + actual);
    }

    public static void main(String[] args) {
        balance("$1,034.50", "DonutSMP", "SamplePlayer", "⚇ ʙᴀʟᴀɴᴄᴇ: §a$1,034.50", "Shards: 21");
        balance("$12.4M", "DonutSMP", "SamplePlayer", "Money:", "$ 12.4 m");
        balance("$7T", "SamplePlayer", "SamplePlayer", "§b$7 T");
        balance("$8K", "DonutSMP", "SamplePlayer", "SamplePlayer", "§b$8 K");
        balance(null, "SamplePlayer", "SamplePlayer", "$1", "$2");
        balance(null, "DonutSMP", "SamplePlayer", "$20", "Pay $900");
        balance(null, "DonutSMP", "SamplePlayer", "Balance $1,40", "Balance $9 and $20");
        balance("$52.9M", "DemoUser", "DemoUser", "§a$ 52.9M");
        balance("$52.9M", "DonutSMP", "DemoUser", "DemoUser", "§a$\u00a052.9M");
        sidebar("$52.9M", "DemoUser", new DonutBalance.SidebarLine("", "§a$\u202f52.9M"));
        sidebar("$52.9M", "DemoUser", new DonutBalance.SidebarLine("§a$", "52.9M"));
        sidebar("$9.4K", "Other title", new DonutBalance.SidebarLine("DemoUser", ""), new DonutBalance.SidebarLine("", "$ 9.4K"));
        sidebar("$2.4B", "Other title", new DonutBalance.SidebarLine("Money", "$ 2.4B"));
        sidebar(null, "Other title", new DonutBalance.SidebarLine("OtherUser", "$ 52.9M"));
        sidebar(null, "DemoUser", new DonutBalance.SidebarLine("$ 19M", "$ 52.9M"));
        sidebar("$6.2B", "Other title", new DonutBalance.SidebarLine("DemoUser", "14"), new DonutBalance.SidebarLine("", "＄ 6.2B"));
        var privacy = DonutBalance.sidebarShape(List.of(new DonutBalance.SidebarLine("DemoUser", "$42.6M")), "DemoUser", "DemoUser", "team", 1, 1, true);
        if (privacy.contains("DemoUser") || privacy.contains("42.6")) throw new AssertionError("Diagnostic leaked sidebar text");
        if (!privacy.contains("formattedAmounts=1") || !privacy.contains("titleSelf=true")) throw new AssertionError("Diagnostic missed fixture shape");
        if (!DonutBalance.isDonut("DonutSMP.NET.:25565") || DonutBalance.isDonut("donutsmp.net.evil.test")
            || DonutBalance.isDonut("donutsmp.net:25566")) throw new AssertionError("Wrong host accepted");
        System.out.println("19 passive balance, redaction and exact-host checks passed.");
    }
}
