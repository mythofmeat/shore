Feature: Reading pictures, sound and video
  The read tool can also show a character a picture, a sound or a video. The
  file goes to the model as media, in a size and a type the model takes, with a
  line of text that says what it is. A picture that a Markdown file shows is
  sent along with the text.

  Background:
    Given the character "ada"
    And ada has the read tool, which Shore runs itself

  Rule: Pictures, sound and video go to the model as media

    Scenario: A picture is described and sent
      Given "beds.png" in ada's workspace is 4000 by 3000 pixels
      And the config has:
        """
        [images.read]
        max_edge = 1000
        """
      When ada reads "beds.png"
      Then the result gives the picture's type, size in pixels and size in bytes
      And the model is sent the picture at 1000 by 750 pixels, and told that it was made smaller

    Scenario: A picture can be read at its full resolution
      Given "beds.png" in ada's workspace is 4000 by 3000 pixels
      When ada reads "beds.png" with original turned on
      Then the model is sent the picture as large as the model takes one

    Scenario Outline: A file named as a picture that can't be sent as one is refused
      Given "roof.png" in ada's workspace is <what>
      When ada reads "roof.png"
      Then Shore refuses because <reason>

      Examples:
        | what                 | reason                            |
        | really a text file   | it isn't a picture Shore can read |
        | a picture of 100 MiB | a picture can be at most 64 MiB   |

    Scenario: Reading at full resolution can be turned off
      Given the config has:
        """
        [images.read]
        allow_original = false
        """
      When ada reads "beds.png" with original turned on
      Then Shore refuses because full resolution is turned off

    Scenario Outline: A sound goes to a model that hears, in a type it takes
      Given ffmpeg is installed
      And ada's model <model>
      When ada reads <sound>
      Then <outcome>

      Examples:
        | model             | sound       | outcome                                      |
        | takes no sound    | an MP3 file | Shore refuses because the model can't hear   |
        | takes MP3 and WAV | an MP3 file | the model is sent the sound as it is         |
        | takes MP3 and WAV | a FLAC file | the model is sent the sound converted to MP3 |

    Scenario Outline: A video goes whole or as its first frame
      Given ffmpeg is installed
      And ada's model <model>
      When ada reads <video>
      Then the model is sent <sent>

      Examples:
        | model               | video            | sent                                 |
        | takes video         | an MP4 of 12 MiB | the video                            |
        | takes video         | an MP4 of 30 MiB | its first frame, and told that it is |
        | takes only pictures | an MP4 of 12 MiB | its first frame, and told that it is |

    Scenario Outline: An option that doesn't fit the file is refused
      When ada reads <file> with <option>
      Then Shore refuses because <reason>

      Examples:
        | file      | option             | reason                        |
        | a picture | a line to start at | lines are only for text files |
        | "beds.md" | original turned on | original is only for pictures |
        | a folder  | a line to start at | the option isn't for folders  |

  Rule: Pictures in a Markdown file are sent with it

    Scenario: Each picture is sent after the line it is on
      Given "garden.md" shows the local pictures "beds.png" and "roof.png"
      When ada reads "garden.md"
      Then the model is sent each picture after the line that shows it

    Scenario Outline: A picture that can't be sent is left out with the reason
      Given "garden.md" shows <pictures>
      When ada reads "garden.md"
      Then the result says that <left out>, because <reason>

      Examples:
        | pictures                           | left out                    | reason                  |
        | "gone.png", which isn't there      | "gone.png" was not attached | it can't be opened      |
        | "beds.png", which is really a text | "beds.png" was not attached | it isn't a picture      |
        | 21 local pictures                  | one more was skipped        | a read sends at most 20 |

    Scenario: A picture on the web is left to the web
      Given "garden.md" shows a picture at a web address
      When ada reads "garden.md"
      Then the model is sent the text and no picture
